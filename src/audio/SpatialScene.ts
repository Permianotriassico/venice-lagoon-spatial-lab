import {
  DEFAULT_HEAD_SHADOW,
  REF_DISTANCE,
  REFLECTION_PATHS,
  SPEED_OF_SOUND,
  dbToGain,
  directPath,
  directionFromYaw,
  distance,
  distanceContrast,
  imageSources,
  lateHeadShelfDb,
  lateSendGain,
  reflectionPath,
  toAudio,
} from '../core/acoustics';
import type { RoomAcoustics } from '../core/acoustics';
import type { Layout, ListenerConfig, SpeakerConfig, Vec3 } from '../core/types';
import { blockRate, instantWriter, smoothWriter } from './params';
import type { ParamWriter } from './params';

const MAX_DELAY = 0.5;
const TAU = 0.03;
/** 延迟时间变化会产生多普勒音高滑动，用更慢的平滑 */
const TAU_DELAY = 0.09;

interface Path {
  delay: DelayNode;
  tone: BiquadFilterNode;
  gain: GainNode;
  panner: PannerNode;
  /** 与 HRTF 支路对齐所需的附加延迟 */
  align: number;
}

interface SpeakerChain {
  input: GainNode;
  direct: Path & { shelf: BiquadFilterNode };
  reflections: Path[];
  lateSend: GainNode;
  lateShelf: BiquadFilterNode;
  lateDelay: DelayNode;
}

function makePanner(ctx: BaseAudioContext, model: PanningModelType): PannerNode {
  const p = ctx.createPanner();
  p.panningModel = model;
  p.distanceModel = 'inverse';
  p.refDistance = REF_DISTANCE;
  p.rolloffFactor = 1;
  p.maxDistance = 1000;
  return p;
}

let latency: Promise<number> | undefined;

/**
 * 浏览器的 HRTF 卷积自带数毫秒处理延迟，而等功率声像器与混响支路没有。
 * 不补偿的话，墙角反射会早于直达声到达，破坏先到声定位。各浏览器数值不同，故实测一次。
 */
export function hrtfLatency(sampleRate: number): Promise<number> {
  latency ??= (async () => {
    const ctx = new OfflineAudioContext(2, 4096, sampleRate);
    const buffer = new AudioBuffer({ length: 1, sampleRate });
    buffer.getChannelData(0)[0] = 1;
    const src = new AudioBufferSourceNode(ctx, { buffer });
    const panner = new PannerNode(ctx, { panningModel: 'HRTF', positionZ: -1 });
    src.connect(panner).connect(ctx.destination);
    src.start();
    const out = (await ctx.startRendering()).getChannelData(0);
    let at = 0;
    for (let i = 0; i < out.length; i++) if (Math.abs(out[i]) > Math.abs(out[at])) at = i;
    return at / sampleRate;
  })();
  return latency;
}

/** 新建上下文后调用一次，见 blockRate */
export function prepareListener(l: AudioListener) {
  blockRate(l.positionX, l.positionY, l.positionZ, l.forwardX, l.forwardY, l.forwardZ, l.upX, l.upY, l.upZ);
}

/** 设置监听者位姿；旧版 Firefox 没有 AudioParam 形式的 listener */
export function writeListener(l: AudioListener, pose: ListenerConfig, w: ParamWriter) {
  const p = toAudio(pose);
  const f = toAudio(directionFromYaw(pose.yaw));
  if (l.positionX) {
    w(l.positionX, p.x);
    w(l.positionY, p.y);
    w(l.positionZ, p.z);
    w(l.forwardX, f.x);
    w(l.forwardY, 0);
    w(l.forwardZ, f.z);
    w(l.upX, 0);
    w(l.upY, 1);
    w(l.upZ, 0);
  } else {
    l.setPosition(p.x, p.y, p.z);
    l.setOrientation(f.x, 0, f.z, 0, 1, 0);
  }
}

/** 把相对 from 位姿的几何关系，等价搬到 to 位姿下（刚体变换） */
export function rebase(v: Vec3, from: ListenerConfig, to: ListenerConfig, isDirection = false): Vec3 {
  const a = ((to.yaw - from.yaw) * Math.PI) / 180;
  const x = isDirection ? v.x : v.x - from.x;
  const y = isDirection ? v.y : v.y - from.y;
  const rx = x * Math.cos(a) - y * Math.sin(a);
  const ry = x * Math.sin(a) + y * Math.cos(a);
  return isDirection
    ? { x: rx, y: ry, z: v.z }
    : { x: rx + to.x, y: ry + to.y, z: v.z - from.z + to.z };
}

/**
 * 一套完整的空间渲染图：8 只音箱 ×（1 路 HRTF 直达 + 6 路一阶镜像 + 4 路墙角二阶镜像 + 混响送出）。
 * 引擎持有两套，瞬时切换布局时在两套之间做 30 ms 交叉淡化。
 */
export class SpatialScene {
  readonly out: GainNode;
  readonly late: GainNode;
  readonly speakers: SpeakerChain[];
  /** 听者背面遮挡强度 0..1，下次 apply 时生效 */
  headShadow = DEFAULT_HEAD_SHADOW;

  constructor(
    private readonly ctx: BaseAudioContext,
    count: number,
    /** hrtfLatency() 的结果 */
    private readonly hrtfDelay: number,
  ) {
    this.out = ctx.createGain();
    this.late = ctx.createGain();
    this.late.channelCount = 1;
    this.late.channelCountMode = 'explicit';
    this.speakers = Array.from({ length: count }, () => this.buildSpeaker());
  }

  private mono(): GainNode {
    const g = this.ctx.createGain();
    g.channelCount = 1;
    g.channelCountMode = 'explicit';
    g.channelInterpretation = 'speakers';
    return g;
  }

  /** 直达声保留逐样本精度：近处急拖时增益变化大，按块更新会有颗粒声；只有 8 路，代价很小 */
  private buildPath(input: AudioNode, model: PanningModelType, direct = false): Path {
    const delay = this.ctx.createDelay(MAX_DELAY);
    const tone = this.ctx.createBiquadFilter();
    tone.type = 'lowpass';
    // Web Audio 低通的 Q 以 dB 计，-3 dB 才是无共振的巴特沃斯响应
    tone.Q.value = -3.01;
    const gain = this.ctx.createGain();
    const panner = makePanner(this.ctx, model);
    if (!direct) {
      const { positionX, positionY, positionZ, orientationX, orientationY, orientationZ } = panner;
      blockRate(positionX, positionY, positionZ, orientationX, orientationY, orientationZ);
    }
    input.connect(delay).connect(tone).connect(gain).connect(panner).connect(this.out);
    return { delay, tone, gain, panner, align: model === 'HRTF' ? 0 : this.hrtfDelay };
  }

  private buildSpeaker(): SpeakerChain {
    const { ctx } = this;
    const input = this.mono();

    const shelf = ctx.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 1800;
    input.connect(shelf);
    const direct = { ...this.buildPath(shelf, 'HRTF', true), shelf };

    const reflections = REFLECTION_PATHS.map((p) =>
      this.buildPath(input, p.length === 1 ? 'HRTF' : 'equalpower'),
    );

    const lateSend = ctx.createGain();
    const lateShelf = ctx.createBiquadFilter();
    lateShelf.type = 'highshelf';
    lateShelf.frequency.value = 1800;
    const lateDelay = ctx.createDelay(MAX_DELAY);
    input.connect(lateSend).connect(lateShelf).connect(lateDelay).connect(this.late);
    return { input, direct, reflections, lateSend, lateShelf, lateDelay };
  }

  /**
   * @param frame AudioListener 当前实际所处的位姿。平时等于 layout.listener；
   *   交叉淡化期间等于旧布局的听者位姿，新场景据此换算坐标，从而两套场景可共用一个 listener。
   */
  apply(layout: Layout, ac: RoomAcoustics, frame: ListenerConfig, time: number, instant: boolean) {
    const w = instant ? instantWriter(time) : smoothWriter(time, TAU);
    const wd = instant ? w : smoothWriter(time, TAU_DELAY);
    layout.speakers.forEach((s, i) => this.applySpeaker(this.speakers[i], s, layout, ac, frame, w, wd));
  }

  private applySpeaker(
    ch: SpeakerChain,
    s: SpeakerConfig,
    layout: Layout,
    ac: RoomAcoustics,
    frame: ListenerConfig,
    w: ParamWriter,
    wd: ParamWriter,
  ) {
    const l = layout.listener;
    const place = (path: Path, pos: Vec3, dir: Vec3) => {
      const same = frame === l;
      const p = toAudio(same ? pos : rebase(pos, l, frame));
      const d = toAudio(same ? dir : rebase(dir, l, frame, true));
      const { panner } = path;
      w(panner.positionX, p.x);
      w(panner.positionY, p.y);
      w(panner.positionZ, p.z);
      w(panner.orientationX, d.x);
      w(panner.orientationY, d.y);
      w(panner.orientationZ, d.z);
      panner.coneInnerAngle = s.coneInnerAngle;
      panner.coneOuterAngle = s.coneOuterAngle;
      panner.coneOuterGain = s.coneOuterGain;
    };

    const dp = directPath(s, l, this.headShadow);
    place(ch.direct, s, directionFromYaw(s.yaw));
    wd(ch.direct.delay.delayTime, dp.delay);
    w(ch.direct.tone.frequency, dp.cutoff);
    w(ch.direct.shelf.gain, dp.shelfDb);
    w(ch.direct.gain.gain, dp.headGain / REF_DISTANCE);

    imageSources(s, s.yaw, layout.room).forEach((img, i) => {
      const path = ch.reflections[i];
      const rp = reflectionPath(img, s, l, ac, this.headShadow);
      place(path, img.pos, img.dir);
      wd(path.delay.delayTime, rp.delay + path.align);
      w(path.tone.frequency, rp.cutoff);
      w(path.gain.gain, (ac.reflectionGain ** img.path.length * rp.headGain) / REF_DISTANCE);
    });

    w(ch.input.gain, dbToGain(s.gainDb) * distanceContrast(dp.distance));
    w(ch.lateSend.gain, lateSendGain(s) * dp.headGain);
    w(ch.lateShelf.gain, lateHeadShelfDb(dp.shade));
    wd(ch.lateDelay.delayTime, distance(s, l) / SPEED_OF_SOUND + this.hrtfDelay);
  }

  /** 彻底拆除节点，避免残留 */
  dispose() {
    for (const s of this.speakers) {
      s.input.disconnect();
      s.lateSend.disconnect();
      s.lateShelf.disconnect();
      s.lateDelay.disconnect();
      s.direct.shelf.disconnect();
      for (const p of [s.direct, ...s.reflections]) {
        p.delay.disconnect();
        p.tone.disconnect();
        p.gain.disconnect();
        p.panner.disconnect();
      }
    }
    this.out.disconnect();
    this.late.disconnect();
  }
}
