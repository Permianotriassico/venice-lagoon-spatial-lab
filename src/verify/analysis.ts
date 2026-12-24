export const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));
export const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

export function rms(b: Float32Array, from = 0, to = b.length): number {
  let s = 0;
  for (let i = Math.floor(from); i < to; i++) s += b[i] * b[i];
  return Math.sqrt(s / Math.max(1, to - from));
}

/** Goertzel：单频幅度 */
export function tone(b: Float32Array, sr: number, f: number, from = 0, to = b.length): number {
  let re = 0;
  let im = 0;
  const n = to - from;
  for (let i = 0; i < n; i++) {
    const h = 1 - Math.cos((2 * Math.PI * i) / n);
    re += b[from + i] * h * Math.cos((2 * Math.PI * f * i) / sr);
    im += b[from + i] * h * Math.sin((2 * Math.PI * f * i) / sr);
  }
  return (2 * Math.hypot(re, im)) / n;
}

/** 右声道相对左声道的到达时间差（微秒，正 = 左耳先到） */
export function itd(l: Float32Array, r: Float32Array, sr: number, from: number, to: number): number {
  let best = 0;
  let bestV = -Infinity;
  for (let lag = -45; lag <= 45; lag++) {
    let v = 0;
    for (let i = from; i < to; i++) v += l[i] * (r[i + lag] ?? 0);
    if (v > bestV) {
      bestV = v;
      best = lag;
    }
  }
  return (best / sr) * 1e6;
}

export function highpass(b: Float32Array, sr: number, f: number): Float32Array {
  const w = (2 * Math.PI * f) / sr;
  const c = Math.cos(w);
  const a = Math.sin(w) / 1.414;
  const out = Float32Array.from(b);
  for (let pass = 0; pass < 2; pass++) {
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < out.length; i++) {
      const x = out[i];
      const y = ((1 + c) / 2 / (1 + a)) * x + z1;
      z1 = (-(1 + c) / (1 + a)) * x + ((2 * c) / (1 + a)) * y + z2;
      z2 = ((1 + c) / 2 / (1 + a)) * x - ((1 - a) / (1 + a)) * y;
      out[i] = y;
    }
  }
  return out;
}

export function peak(b: Float32Array): number {
  let m = 0;
  for (let i = 0; i < b.length; i++) m = Math.max(m, Math.abs(b[i]));
  return m;
}

/** 5 ms 窗的最大短时 RMS；跳过开头 30 ms，避开截取起点造成的滤波器瞬态 */
export function maxShort(b: Float32Array, sr: number): number {
  const n = Math.floor(sr * 0.005);
  let m = 0;
  for (let i = Math.floor(sr * 0.03); i + n <= b.length; i += n) m = Math.max(m, rms(b, i, i + n));
  return m;
}
