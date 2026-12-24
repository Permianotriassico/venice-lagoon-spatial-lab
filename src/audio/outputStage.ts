import type { MonitorMode } from '../core/types';
import { FADE_IN, FADE_OUT, holdParam } from './params';
import limiterUrl from './limiter.worklet.ts?worker&url';

interface IrSlot {
  conv: ConvolverNode;
  gain: GainNode;
}

/** 单声道输入、双耳输出的后期混响；更换脉冲响应时两只卷积器交叉淡化 */
export class LateReverb {
  readonly input: GainNode;
  readonly output: GainNode;
  private current: IrSlot | null = null;
  /** 正在淡出的旧脉冲响应及其清理定时器 */
  private readonly retiring = new Map<IrSlot, ReturnType<typeof setTimeout>>();

  constructor(private readonly ctx: BaseAudioContext) {
    this.input = ctx.createGain();
    this.input.channelCount = 1;
    this.input.channelCountMode = 'explicit';
    this.output = ctx.createGain();
  }

  setIr(ir: readonly [Float32Array, Float32Array], sampleRate: number) {
    const { ctx } = this;
    const buffer = new AudioBuffer({ numberOfChannels: 2, length: ir[0].length, sampleRate });
    buffer.getChannelData(0).set(ir[0]);
    buffer.getChannelData(1).set(ir[1]);
    const conv = ctx.createConvolver();
    conv.normalize = false;
    conv.buffer = buffer;
    const gain = ctx.createGain();
    // 先归零再接入：默认值 1 可能在淡入排上之前漏出一小块
    if (this.current) gain.gain.value = 0;
    this.input.connect(conv).connect(gain).connect(this.output);

    const old = this.current;
    this.current = { conv, gain };
    if (!old) return;
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + 0.27);
    // 旧响应可能自己还没淡入完，从它此刻的增益接着淡出
    holdParam(old.gain.gain, now);
    old.gain.gain.setTargetAtTime(0, now, 0.06);
    this.retire(old, now + 0.9);
  }

  /** 按音频时钟等旧响应淡完再断开；上下文挂起时墙上时钟不可靠 */
  private retire(s: IrSlot, until: number) {
    const check = () => (this.ctx.currentTime >= until ? this.release(s) : this.retire(s, until));
    this.retiring.set(s, setTimeout(check, Math.max(100, (until - this.ctx.currentTime) * 1000)));
  }

  private release(s: IrSlot) {
    clearTimeout(this.retiring.get(s));
    this.retiring.delete(s);
    this.input.disconnect(s.conv);
    s.conv.disconnect();
    s.gain.disconnect();
  }

  dispose() {
    for (const s of [...this.retiring.keys()]) this.release(s);
    if (this.current) this.release(this.current);
    this.current = null;
    this.input.disconnect();
    this.output.disconnect();
  }
}

/** 串扰矩阵系数。amount 0..1 对应侧声道宽度 1 → 0.4，并按扩散声场归一响度 */
export function crossfeedGains(amount: number): { direct: number; cross: number } {
  const width = 1 - 0.6 * amount;
  const norm = 1 / Math.sqrt((1 + width * width) / 2);
  return { direct: ((1 + width) / 2) * norm, cross: ((1 - width) / 2) * norm };
}

/**
 * 监听模式。
 *  - 耳机：双耳信号直通。
 *  - 2.0 音箱：左右同相互馈（等效于收窄侧声道），并略降 HRTF 抬起的高频，
 *    避免双耳信号经音箱二次串扰后声像飘散、音色发尖。
 *    互馈不加延迟：双耳信号本身带有时间差，再延迟会产生干涉，某些频率的声像会翻到对侧；
 *    同相互馈时 |R'|² − |L'|² 与 |R|² − |L|² 恒同号，左右方向不会颠倒。
 */
export class MonitorStage {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly cross: GainNode[];
  private readonly direct: GainNode[];
  private readonly shelf: BiquadFilterNode;

  constructor(private readonly ctx: BaseAudioContext) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.wet.gain.value = 0;
    this.input.connect(this.dry).connect(this.output);

    this.shelf = ctx.createBiquadFilter();
    this.shelf.type = 'highshelf';
    this.shelf.frequency.value = 3500;
    this.shelf.gain.value = -2.5;
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    this.input.connect(this.shelf).connect(split);
    this.direct = [0, 1].map((ch) => {
      const g = ctx.createGain();
      split.connect(g, ch).connect(merge, 0, ch);
      return g;
    });
    this.cross = [0, 1].map((ch) => {
      const g = ctx.createGain();
      split.connect(g, ch).connect(merge, 0, 1 - ch);
      return g;
    });
    merge.connect(this.wet).connect(this.output);
    this.set('headphones', 0.5);
  }

  /** @param amount 串扰与收束强度 0..1 */
  set(mode: MonitorMode, amount: number) {
    const t = this.ctx.currentTime;
    const on = mode === 'speakers';
    this.dry.gain.setTargetAtTime(on ? 0 : 1, t, 0.02);
    this.wet.gain.setTargetAtTime(on ? 1 : 0, t, 0.02);
    const { direct, cross } = crossfeedGains(amount);
    for (const g of this.direct) g.gain.setTargetAtTime(direct, t, 0.02);
    for (const g of this.cross) g.gain.setTargetAtTime(cross, t, 0.02);
  }
}

export interface MeterFrame {
  inL: number;
  inR: number;
  outL: number;
  outR: number;
  minGain: number;
}

/** 砖墙限制器（AudioWorklet）。它是到达 destination 之前的最后一个节点。 */
export async function createLimiter(
  ctx: BaseAudioContext,
  onMeter: (m: MeterFrame) => void,
): Promise<AudioWorkletNode> {
  await ctx.audioWorklet.addModule(limiterUrl);
  const node = new AudioWorkletNode(ctx, 'brickwall-limiter', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: 'explicit',
  });
  node.port.onmessage = (e: MessageEvent<MeterFrame>) => onMeter(e.data);
  return node;
}

export function crossfade(from: AudioParam, to: AudioParam, at: number, seconds: number) {
  for (const p of [from, to]) p.cancelScheduledValues(0);
  from.setValueAtTime(1, at - 0.001);
  to.setValueAtTime(0, at - 0.001);
  from.setValueCurveAtTime(FADE_OUT, at, seconds);
  to.setValueCurveAtTime(FADE_IN, at, seconds);
}
