import { DEFAULT_HEAD_SHADOW, dbToGain, distance, roomAcoustics, yawDelta } from '../core/acoustics';
import type { RoomAcoustics } from '../core/acoustics';
import { cloneLayout } from '../core/layouts';
import { SPEAKER_COUNT } from '../core/types';
import type { Layout, ListenerConfig, MonitorMode, Vec3 } from '../core/types';
import type { Score } from '../music/score';
import type { AssetPool } from '../synth/assetPool';
import { fadeEdges } from '../synth/dsp';
import { SpatialScene, hrtfLatency, prepareListener, writeListener } from './SpatialScene';
import { irRequest } from './ir';
import { LateReverb, MonitorStage, createLimiter, crossfade } from './outputStage';
import type { MeterFrame } from './outputStage';
import { holdParam, instantWriter, smoothWriter } from './params';
import { activeEvents, collectEvents, wrapTime } from './timeline';
import type { ScheduledEvent, TimelineEvent } from './timeline';

export const SAMPLE_RATE = 44100;
/** 调度提前量：足以覆盖 UI 长任务与后台标签页的定时器节流 */
const LOOKAHEAD = 1.4;
const TICK_MS = 80;
/** 输出缓冲。'interactive' 与 'balanced' 在 Windows 上都只有 10 ms，其他程序抢占时容易断音 */
const BUFFER_SECONDS = 0.02;
/** 新场景在静音状态下预热，让延迟线与 HRTF 卷积填满，再做交叉淡化 */
const PREROLL = 0.13;
export const SNAPSHOT_FADE = 0.03;
const FILE_TRIM = 0.5;
const FILE_EDGE = 0.003;
const STOP_FADE = 0.02;
/** 主音量 0 dB 时的固定余量，使默认混音基本不触发限制器 */
const HEADROOM_DB = -4;

interface Voice {
  src: AudioBufferSourceNode;
  gain: GainNode;
  /** 起音的上下文时间 */
  start: number;
  /** 已在淡出，不再重复处理 */
  stopping: boolean;
}

interface Track {
  layers: GainNode[];
  file: GainNode;
  /** 严格单声道汇总点 */
  mono: GainNode;
  /** 独奏/静音门 */
  gate: GainNode;
  analyser: AnalyserNode;
  events: readonly TimelineEvent[];
  voices: Set<Voice>;
}

export interface FileSource {
  name: string;
  duration: number;
  channels: number;
}

export interface EngineStatus {
  ready: boolean;
  playing: boolean;
  error: string | null;
}

interface Graph {
  ctx: AudioContext;
  tracks: Track[];
  scenes: [SpatialScene, SpatialScene];
  reverb: LateReverb;
  monitor: MonitorStage;
  master: GainNode;
  limiter: AudioWorkletNode;
  timer: Worker;
}

/**
 * 空间音频引擎。与 React 完全解耦：UI 只调用方法、在 rAF 中轮询电平与播放位置。
 *
 * 信号流：声源层 → 单声道汇总 → 独奏/静音 → 场景（直达 HRTF + 镜像反射 + 混响送出）
 *         → 监听模式 → 主音量 → 砖墙限制器 → 输出
 */
export class SpatialAudioEngine {
  private graph: Graph | null = null;
  private building: Promise<Graph> | null = null;
  private layout: Layout;
  private acoustics: RoomAcoustics;
  private active: 0 | 1 = 0;
  private switching = false;
  private pending: { layout: Layout; teleport: boolean } | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private irKey = '';
  private irTimer: ReturnType<typeof setTimeout> | undefined;

  private playing = false;
  /** 用户是否希望播放；素材合成期间按暂停可以取消 */
  private wanted = false;
  /** 播放起点：上下文时间 startCtx 对应绝对曲内时间 startAbs */
  private startCtx = 0;
  private startAbs = 0;
  private scheduledTo = 0;
  /** 暂停处的绝对时间；大于等于曲长表示已循环过 */
  private pausedAt = 0;

  /** dispose 时递增，使仍在等待的异步流程作废 */
  private generation = 0;
  /** 每轨的换源请求号：解码完成时若已有更新的请求，旧结果作废 */
  private readonly sourceRequest: number[] = Array(SPEAKER_COUNT).fill(0);
  private files = new Map<number, { info: FileSource; buffer: AudioBuffer }>();
  private audible: boolean[] = Array(SPEAKER_COUNT).fill(true);
  private layerLevels: number[][];
  private monitorMode: MonitorMode = 'headphones';
  private crossfeed = 0.5;
  private masterDb = 0;
  private headShadow = DEFAULT_HEAD_SHADOW;
  private scratch = new Float32Array(1024);

  readonly meter = { outL: 0, outR: 0, inL: 0, inR: 0, minGain: 1, clippedAt: -Infinity };
  onStatus: (s: EngineStatus) => void = () => {};

  constructor(
    layout: Layout,
    private readonly score: Score,
    private readonly pool: AssetPool,
  ) {
    this.layout = cloneLayout(layout);
    this.acoustics = roomAcoustics(layout.room);
    this.layerLevels = score.tracks.map((t) => t.layers.map(() => 1));
  }

  get duration() {
    return this.score.duration;
  }

  get isPlaying() {
    return this.playing;
  }

  get context(): AudioContext | null {
    return this.graph?.ctx ?? null;
  }

  /** 当前曲内位置（秒） */
  get position(): number {
    return wrapTime(this.absPosition, this.duration);
  }

  private get absPosition(): number {
    if (!this.playing || !this.graph) return this.pausedAt;
    return this.startAbs + Math.max(0, this.graph.ctx.currentTime - this.startCtx);
  }

  // ---------------------------------------------------------------- 播控

  async play() {
    this.wanted = true;
    const g = await this.ensureGraph();
    if (!this.wanted || this.graph !== g) return;
    if (g.ctx.state !== 'running') await g.ctx.resume();
    await this.pool.ready;
    if (this.playing || !this.wanted || this.graph !== g) return;
    this.playing = true;
    this.startFrom(this.pausedAt);
    this.emit();
  }

  pause() {
    this.wanted = false;
    if (!this.playing) return;
    const abs = this.absPosition;
    this.pausedAt = wrapTime(abs, this.duration) + (abs >= this.duration ? this.duration : 0);
    this.playing = false;
    this.stopVoices();
    this.emit();
  }

  seek(t: number) {
    const pos = wrapTime(t, this.duration);
    if (this.playing) {
      this.stopVoices();
      this.startFrom(pos);
    } else {
      this.pausedAt = pos;
    }
  }

  reset() {
    this.pause();
    this.pausedAt = 0;
  }

  private startFrom(abs: number) {
    const { ctx, tracks } = this.graph!;
    this.startCtx = ctx.currentTime + 0.06;
    this.startAbs = abs;
    this.scheduledTo = abs;
    tracks.forEach((_, i) => this.resumeTrack(i, abs));
    this.tick();
  }

  private resumeTrack(i: number, abs: number) {
    for (const s of activeEvents(this.graph!.tracks[i].events, this.duration, abs)) this.startVoice(i, s);
  }

  private tick() {
    if (!this.playing || !this.graph) return;
    const now = this.startAbs + this.graph.ctx.currentTime - this.startCtx;
    const to = now + LOOKAHEAD;
    if (to <= this.scheduledTo) return;
    this.graph.tracks.forEach((track, i) => {
      for (const s of collectEvents(track.events, this.duration, this.scheduledTo, to)) {
        this.startVoice(i, s);
      }
    });
    this.scheduledTo = to;
  }

  private startVoice(trackIndex: number, s: ScheduledEvent) {
    const { ctx, tracks } = this.graph!;
    const track = tracks[trackIndex];
    const { ev } = s;
    const file = ev.layer < 0;
    const buffer = file ? this.files.get(trackIndex)?.buffer : this.pool.buffer(ev.asset);
    if (!buffer) return;

    let when = this.startCtx + (s.at - this.startAbs);
    let offset = s.offset;
    const late = ctx.currentTime + 0.005 - when;
    if (late > 0) {
      when += late;
      offset += late;
    }
    const remaining = ev.dur - offset;
    if (remaining <= 0 || offset * ev.rate >= buffer.duration) return;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = ev.rate;
    const gain = ctx.createGain();
    // 起音之前必须为 0：默认值 1 会在“临起音时被停止”的情况下漏出声音
    gain.gain.value = 0;
    if (offset > 0) {
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(ev.gain, when + 0.015);
    } else {
      gain.gain.setValueAtTime(ev.gain, when);
    }
    const end = when + Math.max(remaining, 0.016);
    gain.gain.setValueAtTime(ev.gain, end);
    gain.gain.linearRampToValueAtTime(0, end + ev.release);
    src.connect(gain).connect(file ? track.file : track.layers[ev.layer]);
    src.start(when, offset * ev.rate);
    src.stop(end + ev.release + 0.005);

    const voice: Voice = { src, gain, start: when, stopping: false };
    track.voices.add(voice);
    src.onended = () => {
      src.disconnect();
      gain.disconnect();
      track.voices.delete(voice);
    };
  }

  private stopVoices(only?: number) {
    const g = this.graph;
    if (!g) return;
    const t = g.ctx.currentTime;
    g.tracks.forEach((track, i) => {
      if (only !== undefined && i !== only) return;
      for (const v of track.voices) {
        if (v.stopping) continue;
        if (v.start > t + STOP_FADE + BUFFER_SECONDS) {
          // 还远未起音：直接撤销
          v.src.onended = null;
          v.src.stop();
          v.src.disconnect();
          v.gain.disconnect();
          track.voices.delete(v);
          continue;
        }
        v.stopping = true;
        holdParam(v.gain.gain, t);
        v.gain.gain.setTargetAtTime(0, t, STOP_FADE / 4);
        v.src.stop(t + STOP_FADE * 2);
      }
    });
  }

  // ---------------------------------------------------------------- 布局

  /**
   * 更新布局。连续拖拽走参数平滑；瞬时切换（快照、预设、导入、大跨度跳变、指向性改变）
   * 走双场景 30 ms 交叉淡化。
   */
  setLayout(next: Layout, teleport = false) {
    const layout = cloneLayout(next);
    if (!this.graph) {
      this.layout = layout;
      this.acoustics = roomAcoustics(layout.room);
      return;
    }
    if (this.switching) {
      this.pending = { layout, teleport: teleport || (this.pending?.teleport ?? false) };
      return;
    }
    if (this.graph.ctx.state !== 'running') this.jumpTo(layout);
    else if (teleport || this.needsCrossfade(this.layout, layout)) this.crossfadeTo(layout);
    else this.glideTo(layout);
  }

  private needsCrossfade(a: Layout, b: Layout): boolean {
    const far = (p: Vec3, q: Vec3) => distance(p, q) > 2.5;
    if (Math.abs(yawDelta(a.listener.yaw, b.listener.yaw)) > 60 || far(a.listener, b.listener)) return true;
    return b.speakers.some((s, i) => {
      const o = a.speakers[i];
      return (
        // 锥角不是 AudioParam，直接写入会产生阶跃
        s.coneInnerAngle !== o.coneInnerAngle ||
        s.coneOuterAngle !== o.coneOuterAngle ||
        s.coneOuterGain !== o.coneOuterGain ||
        Math.abs(yawDelta(o.yaw, s.yaw)) > 60 ||
        far(s, o)
      );
    });
  }

  /** 上下文挂起、没有声音输出时直接就位，恢复播放后不必再等交叉淡化 */
  private jumpTo(layout: Layout) {
    const { ctx, scenes } = this.graph!;
    this.adopt(layout);
    const t = ctx.currentTime;
    writeListener(ctx.listener, layout.listener, instantWriter(t));
    scenes[this.active].apply(layout, this.acoustics, layout.listener, t, true);
  }

  private glideTo(layout: Layout) {
    const { ctx, scenes } = this.graph!;
    this.adopt(layout);
    const t = ctx.currentTime;
    writeListener(ctx.listener, layout.listener, smoothWriter(t, 0.03));
    scenes[this.active].apply(layout, this.acoustics, layout.listener, t, false);
  }

  private adopt(layout: Layout) {
    this.layout = layout;
    this.acoustics = roomAcoustics(layout.room);
    // 只在这里交给场景：交叉淡化途中改强度会排队，不会在淡化末尾造成阶跃
    for (const s of this.graph!.scenes) s.headShadow = this.headShadow;
    this.requestIr();
  }

  private crossfadeTo(layout: Layout) {
    const { ctx, scenes } = this.graph!;
    const from = scenes[this.active];
    const next = this.active === 0 ? 1 : 0;
    const to = scenes[next];
    const oldPose: ListenerConfig = this.layout.listener;
    this.switching = true;
    this.adopt(layout);
    // listener 可能仍在滑向 oldPose，预热时间足够它到位，不需要（也不能）强制跳过去
    to.apply(layout, this.acoustics, oldPose, ctx.currentTime, true);
    this.connectScene(next, true);
    const at = ctx.currentTime + PREROLL;
    crossfade(from.out.gain, to.out.gain, at, SNAPSHOT_FADE);
    crossfade(from.late.gain, to.late.gain, at, SNAPSHOT_FADE);

    this.whenAudioReaches(at + SNAPSHOT_FADE + 0.02, () => {
      this.connectScene(this.active, false);
      this.active = next;
      // listener 与新场景坐标在同一时刻跳到真实位姿：相对几何不变，听感无变化
      // 必须落在渲染块边界（提前半个样本防舍入）：listener 与反射声按块更新，直达声逐样本更新，
      // 不对齐时两者会错开至多一块，听成一声轻响
      const block = 128 / ctx.sampleRate;
      // 至少提前两个输出缓冲，免得写到一半就被音频线程取走
      const lead = Math.max(0.04, ctx.baseLatency * 2 || 0);
      const t = Math.ceil((ctx.currentTime + lead) / block) * block - 0.5 / ctx.sampleRate;
      writeListener(ctx.listener, layout.listener, instantWriter(t));
      to.apply(layout, this.acoustics, layout.listener, t, true);
      this.whenAudioReaches(t + 0.01, () => {
        this.switching = false;
        const p = this.pending;
        this.pending = null;
        if (p) this.setLayout(p.layout, p.teleport);
      });
    });
  }

  /** 等到音频时钟（而非墙上时钟）走过 t 再执行；上下文被挂起时继续等待 */
  private whenAudioReaches(t: number, fn: () => void) {
    const ctx = this.graph?.ctx;
    if (!ctx) return;
    const id = setTimeout(
      () => {
        this.timers.delete(id);
        if (this.graph?.ctx !== ctx) return;
        if (ctx.currentTime >= t) fn();
        else this.whenAudioReaches(t, fn);
      },
      Math.max(ctx.state === 'running' ? 5 : 100, (t - ctx.currentTime) * 1000 + 5),
    );
    this.timers.add(id);
  }

  private connectScene(index: 0 | 1, on: boolean) {
    const { tracks, scenes } = this.graph!;
    tracks.forEach((track, i) => {
      const input = scenes[index].speakers[i].input;
      if (on) track.gate.connect(input);
      else track.gate.disconnect(input);
    });
  }

  private requestIr() {
    const key = JSON.stringify(this.layout.room);
    if (key === this.irKey) return;
    clearTimeout(this.irTimer);
    this.irTimer = setTimeout(() => void this.updateIr(key), 120);
  }

  private async updateIr(key: string) {
    const ir = await this.pool.ir(irRequest(this.acoustics, SAMPLE_RATE));
    if (!this.graph || key !== JSON.stringify(this.layout.room) || key === this.irKey) return;
    this.irKey = key;
    this.graph.reverb.setIr(ir, SAMPLE_RATE);
  }

  // ---------------------------------------------------------------- 混音

  setAudible(audible: boolean[]) {
    this.audible = [...audible];
    const g = this.graph;
    if (!g) return;
    g.tracks.forEach((t, i) => t.gate.gain.setTargetAtTime(audible[i] ? 1 : 0, g.ctx.currentTime, 0.012));
  }

  setLayerLevel(track: number, layer: number, level: number) {
    this.layerLevels[track][layer] = level;
    const g = this.graph;
    g?.tracks[track].layers[layer].gain.setTargetAtTime(level, g.ctx.currentTime, 0.02);
  }

  setMonitor(mode: MonitorMode, crossfeed: number) {
    this.monitorMode = mode;
    this.crossfeed = crossfeed;
    this.graph?.monitor.set(mode, crossfeed);
  }

  /** 听者背面遮挡强度 0..1 */
  setHeadShadow(amount: number) {
    this.headShadow = amount;
    this.setLayout(this.pending?.layout ?? this.layout);
  }

  setMasterDb(db: number) {
    this.masterDb = db;
    const g = this.graph;
    g?.master.gain.setTargetAtTime(dbToGain(db + HEADROOM_DB), g.ctx.currentTime, 0.02);
  }

  /** 某轨道送往音箱前的瞬时电平（线性 RMS），供波纹动画使用 */
  level(track: number): number {
    const g = this.graph;
    if (!g) return 0;
    const buf = this.scratch;
    g.tracks[track].analyser.getFloatTimeDomainData(buf);
    let s = 0;
    for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length) * dbToGain(this.layout.speakers[track].gainDb);
  }

  // ---------------------------------------------------------------- 本地文件

  /** @returns 解码期间同一音箱又换了别的声源（或引擎已销毁）时返回 null，调用方应忽略 */
  async loadFile(track: number, file: File): Promise<FileSource | null> {
    const request = ++this.sourceRequest[track];
    const g = await this.ensureGraph();
    const stale = () => request !== this.sourceRequest[track] || this.graph !== g;
    if (stale()) return null;
    let decoded: AudioBuffer;
    try {
      decoded = await g.ctx.decodeAudioData(await file.arrayBuffer());
    } catch {
      if (stale()) return null;
      throw new Error(`无法解码「${file.name}」，请使用 WAV、MP3 或 OGG 文件`);
    }
    if (stale()) return null;
    if (decoded.duration < 0.25) throw new Error(`「${file.name}」太短，无法播放`);
    const mono = new AudioBuffer({
      numberOfChannels: 1,
      length: decoded.length,
      sampleRate: decoded.sampleRate,
    });
    const out = mono.getChannelData(0);
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const d = decoded.getChannelData(c);
      for (let i = 0; i < out.length; i++) out[i] += d[i] / decoded.numberOfChannels;
    }
    // 首尾常不在零点，起播、循环相接和收尾处会咔嗒一声
    fadeEdges(out, mono.sampleRate, FILE_EDGE, FILE_EDGE);
    const info = { name: file.name, duration: mono.duration, channels: decoded.numberOfChannels };
    this.files.set(track, { info, buffer: mono });
    this.swapSource(track, fileEvents(mono.duration, this.duration));
    return info;
  }

  clearFile(track: number) {
    this.sourceRequest[track]++;
    if (!this.files.delete(track)) return;
    this.swapSource(track, this.score.tracks[track].events);
  }

  private swapSource(track: number, events: readonly TimelineEvent[]) {
    // 主线程卡顿后调度可能落后于播放位置；先补齐，免得换源后同一事件再被补调度一次
    this.tick();
    this.stopVoices(track);
    this.graph!.tracks[track].events = events;
    if (!this.playing) return;
    const abs = this.startAbs + Math.max(0, this.graph!.ctx.currentTime + 0.03 - this.startCtx);
    this.resumeTrack(track, abs);
    for (const s of collectEvents(events, this.duration, abs, this.scheduledTo)) {
      this.startVoice(track, s);
    }
  }

  // ---------------------------------------------------------------- 图的构建与销毁

  private ensureGraph(): Promise<Graph> {
    if (this.graph) return Promise.resolve(this.graph);
    const generation = this.generation;
    this.building ??= this.build(generation).catch((e: unknown) => {
      if (generation !== this.generation) throw e;
      this.building = null;
      this.emit(e instanceof Error ? e.message : String(e));
      throw e;
    });
    return this.building;
  }

  private async build(generation: number): Promise<Graph> {
    const ctx = new AudioContext({ latencyHint: BUFFER_SECONDS, sampleRate: SAMPLE_RATE });
    let limiter: AudioWorkletNode;
    let align: number;
    try {
      limiter = await createLimiter(ctx, (m) => this.onMeter(m));
      align = await hrtfLatency(SAMPLE_RATE);
      if (generation !== this.generation) throw new Error('音频引擎已销毁');
    } catch (e) {
      await ctx.close();
      throw e;
    }
    const master = ctx.createGain();
    master.gain.value = dbToGain(this.masterDb + HEADROOM_DB);
    const monitor = new MonitorStage(ctx);
    const reverb = new LateReverb(ctx);
    const scenes: [SpatialScene, SpatialScene] = [
      new SpatialScene(ctx, SPEAKER_COUNT, align),
      new SpatialScene(ctx, SPEAKER_COUNT, align),
    ];
    for (const s of scenes) {
      s.out.connect(monitor.input);
      s.late.connect(reverb.input);
    }
    reverb.output.connect(monitor.input);
    monitor.output.connect(master).connect(limiter).connect(ctx.destination);

    const tracks = this.score.tracks.map((t, i): Track => {
      const mono = ctx.createGain();
      mono.channelCount = 1;
      mono.channelCountMode = 'explicit';
      mono.channelInterpretation = 'speakers';
      const layers = t.layers.map((_, j) => {
        const g = ctx.createGain();
        g.gain.value = this.layerLevels[i][j];
        g.connect(mono);
        return g;
      });
      const file = ctx.createGain();
      file.gain.value = FILE_TRIM;
      file.connect(mono);
      const gate = ctx.createGain();
      gate.gain.value = this.audible[i] ? 1 : 0;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      mono.connect(gate).connect(analyser);
      return { layers, file, mono, gate, analyser, events: t.events, voices: new Set() };
    });

    const timer = new Worker(new URL('./timer.worker.ts', import.meta.url), { type: 'module' });
    timer.onmessage = () => this.tick();
    timer.postMessage(TICK_MS);

    const graph: Graph = { ctx, tracks, scenes, reverb, monitor, master, limiter, timer };
    this.graph = graph;
    monitor.set(this.monitorMode, this.crossfeed);
    const t = ctx.currentTime;
    prepareListener(ctx.listener);
    writeListener(ctx.listener, this.layout.listener, instantWriter(t));
    scenes[0].headShadow = this.headShadow;
    scenes[0].apply(this.layout, this.acoustics, this.layout.listener, t, true);
    scenes[1].out.gain.value = 0;
    scenes[1].late.gain.value = 0;
    this.connectScene(0, true);
    await this.updateIr(JSON.stringify(this.layout.room));
    if (this.graph === graph) this.emit();
    return graph;
  }

  private onMeter(m: MeterFrame) {
    Object.assign(this.meter, m);
    // 进入限制器前超过 0 dBFS，说明没有限制器就会削波
    if (Math.max(m.inL, m.inR) > 1) this.meter.clippedAt = performance.now();
  }

  private emit(error: string | null = null) {
    this.onStatus({ ready: this.graph !== null, playing: this.playing, error });
  }

  /** 供自检：当前仍存活的发声节点数 */
  get voiceCount() {
    return this.graph?.tracks.reduce((n, t) => n + t.voices.size, 0) ?? 0;
  }

  async dispose() {
    clearTimeout(this.irTimer);
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    const g = this.graph;
    this.generation++;
    this.pausedAt = this.position;
    this.playing = false;
    this.wanted = false;
    this.graph = null;
    this.building = null;
    this.irKey = '';
    this.active = 0;
    this.switching = false;
    this.pending = null;
    if (!g) return;
    g.timer.terminate();
    for (const t of g.tracks) for (const v of t.voices) v.src.stop();
    g.scenes.forEach((s) => s.dispose());
    g.reverb.dispose();
    g.limiter.port.onmessage = null;
    await g.ctx.close();
  }
}

/** 本地文件按自身长度首尾相接铺满整条时间轴，与内置编曲同步 */
export function fileEvents(fileDuration: number, total: number): TimelineEvent[] {
  const out: TimelineEvent[] = [];
  // 末尾不足 0.5 秒的零头留白，避免长度略短于全曲的分轨在循环点前“闪回”开头
  for (let t = 0; t === 0 || total - t > 0.5; t += fileDuration) {
    out.push({ t, dur: Math.min(fileDuration, total - t), release: 0.005, layer: -1, asset: '', gain: 1, rate: 1 });
  }
  return out;
}
