/** 与平台无关的小型 DSP 工具（浏览器 Worker 与 Node 测试共用） */

export type Rng = () => number;

export function makeRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export const mtof = (m: number) => 440 * 2 ** ((m - 69) / 12);

type FilterType = 'lowpass' | 'highpass' | 'bandpass' | 'peak' | 'highshelf' | 'lowshelf';

export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  constructor(
    private readonly type: FilterType,
    private readonly sr: number,
    f: number,
    q = 0.707,
    gainDb = 0,
  ) {
    this.set(f, q, gainDb);
  }

  set(f: number, q = 0.707, gainDb = 0) {
    const w = (2 * Math.PI * Math.min(f, this.sr * 0.49)) / this.sr;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    const A = 10 ** (gainDb / 40);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let a0 = 1 + alpha;
    let a1 = -2 * c;
    let a2 = 1 - alpha;
    const s = 2 * Math.sqrt(A) * alpha;
    switch (this.type) {
      case 'lowpass':
        b0 = b2 = (1 - c) / 2;
        b1 = 1 - c;
        break;
      case 'highpass':
        b0 = b2 = (1 + c) / 2;
        b1 = -(1 + c);
        break;
      case 'bandpass':
        b0 = alpha;
        b2 = -alpha;
        break;
      case 'peak':
        b0 = 1 + alpha * A;
        b1 = -2 * c;
        b2 = 1 - alpha * A;
        a0 = 1 + alpha / A;
        a2 = 1 - alpha / A;
        break;
      case 'highshelf':
        b0 = A * (A + 1 + (A - 1) * c + s);
        b1 = -2 * A * (A - 1 + (A + 1) * c);
        b2 = A * (A + 1 + (A - 1) * c - s);
        a0 = A + 1 - (A - 1) * c + s;
        a1 = 2 * (A - 1 - (A + 1) * c);
        a2 = A + 1 - (A - 1) * c - s;
        break;
      case 'lowshelf':
        b0 = A * (A + 1 - (A - 1) * c + s);
        b1 = 2 * A * (A - 1 - (A + 1) * c);
        b2 = A * (A + 1 - (A - 1) * c - s);
        a0 = A + 1 + (A - 1) * c + s;
        a1 = -2 * (A - 1 + (A + 1) * c);
        a2 = A + 1 + (A - 1) * c - s;
        break;
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  run(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

export function filterInPlace(buf: Float32Array, ...filters: Biquad[]) {
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i];
    for (const f of filters) x = f.run(x);
    buf[i] = x;
  }
}

/** 叠加一个指数衰减正弦（谐振器递推，极快） */
export function addPartial(
  out: Float32Array,
  sr: number,
  freq: number,
  amp: number,
  t60: number,
  start = 0,
  phase = 0,
) {
  if (freq >= sr * 0.47 || freq <= 0) return;
  const i0 = Math.max(0, Math.floor(start * sr));
  const w = (2 * Math.PI * freq) / sr;
  const r = Math.exp(-6.9078 / (t60 * sr));
  const k1 = 2 * r * Math.cos(w);
  const k2 = -r * r;
  let y1 = (amp * Math.sin(phase - w)) / r;
  let y2 = (amp * Math.sin(phase - 2 * w)) / (r * r);
  const end = Math.min(out.length, i0 + Math.ceil(t60 * 1.4 * sr));
  for (let i = i0; i < end; i++) {
    const y = k1 * y1 + k2 * y2;
    out[i] += y;
    y2 = y1;
    y1 = y;
  }
}

export function peakOf(b: Float32Array): number {
  let p = 0;
  for (let i = 0; i < b.length; i++) {
    const a = Math.abs(b[i]);
    if (a > p) p = a;
  }
  return p;
}

export function normalize(b: Float32Array, peak: number): Float32Array {
  const p = peakOf(b);
  if (p > 0) {
    const k = peak / p;
    for (let i = 0; i < b.length; i++) b[i] *= k;
  }
  return b;
}

export function rmsOf(b: Float32Array, from = 0, to = b.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += b[i] * b[i];
  return Math.sqrt(s / Math.max(1, to - from));
}

/** 按 RMS 归一，同时限制峰值 */
export function normalizeRms(b: Float32Array, rms: number, maxPeak = 0.95): Float32Array {
  const r = rmsOf(b);
  if (r === 0) return b;
  const k = Math.min(rms / r, maxPeak / peakOf(b));
  for (let i = 0; i < b.length; i++) b[i] *= k;
  return b;
}

/** 首尾升余弦淡化（秒） */
export function fadeEdges(b: Float32Array, sr: number, fadeIn: number, fadeOut: number) {
  const a = Math.min(b.length, Math.floor(fadeIn * sr));
  const z = Math.min(b.length, Math.floor(fadeOut * sr));
  for (let i = 0; i < a; i++) b[i] *= Math.sin(((i / a) * Math.PI) / 2) ** 2;
  for (let i = 0; i < z; i++) b[b.length - 1 - i] *= Math.sin(((i / z) * Math.PI) / 2) ** 2;
}

/** 等功率首尾淡化，用于首尾相叠的连续纹理 */
export function fadeEqualPower(b: Float32Array, sr: number, fade: number) {
  const n = Math.min(b.length >> 1, Math.floor(fade * sr));
  for (let i = 0; i < n; i++) {
    const g = Math.sin(((i / n) * Math.PI) / 2);
    b[i] *= g;
    b[b.length - 1 - i] *= g;
  }
}

/** 粉红噪声（Paul Kellet 近似） */
export function pinkNoise(rng: Rng): () => number {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  return () => {
    const w = rng() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    return (b0 + b1 + b2 + w * 0.1848) * 0.25;
  };
}

/** 平滑随机漫步 0..1：以 rate Hz 取随机目标点并做余弦插值 */
export function smoothRandom(rng: Rng, sr: number, rate: number): () => number {
  let a = rng();
  let b = rng();
  let phase = rng();
  const inc = rate / sr;
  return () => {
    phase += inc;
    if (phase >= 1) {
      phase -= 1;
      a = b;
      b = rng();
    }
    return a + (b - a) * (0.5 - 0.5 * Math.cos(phase * Math.PI));
  };
}

/** 户外水面的弥散余响：稀疏反馈延迟网络，单声道，远处声源使用 */
export function diffuseTail(
  dry: Float32Array,
  sr: number,
  wet: number,
  t60: number,
  damp: number,
): Float32Array {
  const lens = [0.0713, 0.0937, 0.1171, 0.1493].map((s) => Math.floor(s * sr));
  const lines = lens.map((n) => new Float32Array(n));
  const gains = lens.map((n) => 10 ** ((-3 * n) / sr / t60));
  const lp = [0, 0, 0, 0];
  const idx = [0, 0, 0, 0];
  const k = 1 - Math.exp((-2 * Math.PI * damp) / sr);
  const out = new Float32Array(dry.length);
  for (let i = 0; i < dry.length; i++) {
    let s = 0;
    for (let j = 0; j < 4; j++) {
      lp[j] += k * (lines[j][idx[j]] - lp[j]);
      s += lp[j];
    }
    out[i] = dry[i] + wet * s * 0.5;
    for (let j = 0; j < 4; j++) {
      lines[j][idx[j]] = dry[i] + gains[j] * (lp[j] - s * 0.5);
      if (++idx[j] >= lens[j]) idx[j] = 0;
    }
  }
  return out;
}
