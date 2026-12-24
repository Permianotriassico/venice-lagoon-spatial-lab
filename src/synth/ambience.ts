import {
  Biquad, addPartial, diffuseTail, fadeEdges, fadeEqualPower, filterInPlace, mtof, normalize, normalizeRms,
  pinkNoise, smoothRandom,
} from './dsp';
import type { Rng } from './dsp';

/** 海鸥：一串下滑的带谐波长鸣，前几声渐强，之后渐弱 */
export function gull(sr: number, dur: number, rng: Rng): Float32Array {
  const dry = new Float32Array(Math.ceil(dur * sr));
  const calls = 2 + Math.floor(rng() * 4);
  const base = 780 + rng() * 260;
  const laugh = rng() < 0.4;
  let t = 0.05;
  for (let c = 0; c < calls; c++) {
    const len = laugh ? 0.16 + rng() * 0.07 : 0.34 + rng() * 0.24;
    const level = 0.5 + 0.5 * Math.sin((Math.PI * (c + 1)) / (calls + 1));
    const f0 = base * (1 + 0.08 * (rng() - 0.5));
    const rasp = smoothRandom(rng, sr, 90);
    let phase = 0;
    const at = Math.floor(t * sr);
    const n = Math.floor(len * sr);
    for (let i = 0; i < n && at + i < dry.length; i++) {
      const x = i / n;
      // “kee-ow”：快速上扬后长下滑
      const contour = x < 0.18 ? 0.8 + (0.55 * x) / 0.18 : 1.35 - 0.6 * ((x - 0.18) / 0.82) ** 0.8;
      phase += (f0 * contour * (1 + 0.02 * (rasp() - 0.5))) / sr;
      const w = 2 * Math.PI * phase;
      const env = Math.min(1, x / 0.06) * (1 - x) ** 0.7;
      const v =
        0.55 * Math.sin(w) + 0.8 * Math.sin(2 * w + 0.4) + 0.5 * Math.sin(3 * w + 1.1) +
        0.28 * Math.sin(4 * w) + 0.14 * Math.sin(5 * w);
      dry[at + i] += v * env * level * (0.8 + 0.4 * rasp());
    }
    t += len + (laugh ? 0.05 : 0.12) + rng() * 0.12;
  }
  const far = rng();
  filterInPlace(dry, new Biquad('lowpass', sr, 5200 - 2600 * far, 0.6));
  const out = diffuseTail(dry, sr, 0.2 + 0.35 * far, 1.5, 2600);
  fadeEdges(out, sr, 0.005, 0.8);
  return normalize(out, 0.6);
}

/** 泻湖涉禽：清澈的上扬双音哨声 */
export function wader(sr: number, dur: number, rng: Rng): Float32Array {
  const dry = new Float32Array(Math.ceil(dur * sr));
  const reps = 1 + Math.floor(rng() * 3);
  const f0 = 1500 + rng() * 700;
  let t = 0.05;
  for (let r = 0; r < reps; r++) {
    for (const [len, a, b, g] of [[0.22, 0.86, 1, 0.7], [0.42, 1.12, 1.42, 1]] as const) {
      const at = Math.floor(t * sr);
      const n = Math.floor(len * sr);
      let phase = 0;
      for (let i = 0; i < n && at + i < dry.length; i++) {
        const x = i / n;
        phase += (f0 * (a + (b - a) * x * x) * (1 + 0.012 * Math.sin(2 * Math.PI * 26 * x * len))) / sr;
        const w = 2 * Math.PI * phase;
        dry[at + i] += (Math.sin(w) + 0.12 * Math.sin(2 * w)) * Math.sin(Math.PI * x) ** 0.8 * g;
      }
      t += len + 0.03;
    }
    t += 0.35 + rng() * 0.3;
  }
  const out = diffuseTail(dry, sr, 0.35, 1.7, 3200);
  fadeEdges(out, sr, 0.005, 0.8);
  return normalize(out, 0.5);
}

/** 钟楼：教堂钟分音列（hum / prime / tierce / quint / nominal），隔水后高频已被吸收 */
export function bell(sr: number, dur: number, midi: number, rng: Rng): Float32Array {
  const dry = new Float32Array(Math.ceil(dur * sr));
  const f = mtof(midi) * 2 ** (-14 / 1200);
  const partials = [
    [0.5, 0.5, 12], [1, 0.75, 8], [1.19, 0.7, 6.5], [1.5, 0.28, 4.5], [2, 1, 5],
    [2.51, 0.3, 2.6], [2.66, 0.24, 2.4], [3.01, 0.32, 2], [4.17, 0.2, 1.3], [5.43, 0.1, 0.8],
  ];
  for (const [ratio, amp, t60] of partials) {
    const beat = 0.25 + rng() * 0.5;
    addPartial(dry, sr, f * ratio, amp * 0.6, t60, 0.01, rng() * 6);
    addPartial(dry, sr, f * ratio + beat, amp * 0.4, t60 * 0.9, 0.01, rng() * 6);
  }
  const lp = new Biquad('lowpass', sr, 1200, 0.7);
  for (let i = 0; i < 0.06 * sr; i++) dry[i] += lp.run(rng() * 2 - 1) * 0.6 * Math.exp(-i / (0.012 * sr));
  filterInPlace(dry, new Biquad('lowpass', sr, 2600, 0.6), new Biquad('highpass', sr, 180, 0.7));
  const out = diffuseTail(dry, sr, 0.45, 3.2, 1800);
  fadeEdges(out, sr, 0.012, 2.5);
  return normalize(out, 0.7);
}

export function wind(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const noise = pinkNoise(rng);
  const body = new Biquad('bandpass', sr, 420, 0.6);
  const edge = new Biquad('bandpass', sr, 1100, 3);
  const gust = smoothRandom(rng, sr, 0.22);
  const flutter = smoothRandom(rng, sr, 1.6);
  const tune = smoothRandom(rng, sr, 0.3);
  for (let i = 0; i < out.length; i++) {
    const g = 0.25 + 0.75 * gust() ** 1.5;
    const fl = flutter();
    const tn = tune();
    if ((i & 63) === 0) {
      body.set(480 + 620 * g, 0.7);
      edge.set(1000 + 1300 * tn, 3.2);
    }
    const x = noise();
    out[i] = (body.run(x) + 0.35 * edge.run(x) * g) * g * (0.75 + 0.5 * fl);
  }
  normalizeRms(out, 0.12);
  fadeEqualPower(out, sr, 7);
  return out;
}

/** 单个气泡：音高上滑的短衰减正弦（Minnaert 共振的常见近似） */
function bubble(out: Float32Array, sr: number, t: number, f: number, amp: number, rng: Rng) {
  const tau = 0.012 + 9 / f + rng() * 0.012;
  const rise = 0.8 + rng() * 2.2;
  const n = Math.floor(tau * 6 * sr);
  const at = Math.floor(t * sr);
  let phase = 0;
  for (let i = 0; i < n && at + i < out.length; i++) {
    const s = i / sr;
    phase += (f * (1 + rise * s)) / sr;
    out[at + i] += amp * Math.sin(2 * Math.PI * phase) * Math.exp(-s / tau) * Math.min(1, i / 40);
  }
}

/** 连续荡漾：低频水体起伏 + 随浪涌聚集的气泡群 + 细碎水面高频 */
export function water(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const noise = pinkNoise(rng);
  const low = new Biquad('bandpass', sr, 260, 0.6);
  const mid = new Biquad('bandpass', sr, 900, 0.7);
  const surge = smoothRandom(rng, sr, 0.5);
  const lap = smoothRandom(rng, sr, 1.9);
  const density: number[] = [];
  for (let i = 0; i < out.length; i++) {
    const s = surge();
    const l = lap();
    const e = 0.18 + 0.55 * s * s + 0.45 * l ** 3;
    if (i % 441 === 0) density.push(e);
    if ((i & 63) === 0) mid.set(600 + 900 * l, 0.8);
    const x = noise();
    out[i] = (low.run(x) * 0.9 + mid.run(x) * 0.55 * l) * e;
  }
  normalizeRms(out, 0.05);
  const step = 441 / sr;
  density.forEach((e, k) => {
    if (rng() < e * 0.42) {
      const f = 260 * 7 ** (rng() ** 1.5);
      bubble(out, sr, k * step + rng() * step, f, 0.11 * e * (0.3 + rng()) * (500 / f) ** 0.3, rng);
    }
  });
  normalizeRms(out, 0.1);
  fadeEqualPower(out, sr, 5);
  return out;
}

/** 浪头拍打石岸（偏钝）或木桩（带空腔共鸣），随后回落的碎水 */
export function slap(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const wood = rng() < 0.45;
  const lp = new Biquad('lowpass', sr, wood ? 700 : 1100, 0.7);
  const sheet = new Biquad('bandpass', sr, 1900, 0.6);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const w = rng() * 2 - 1;
    const hit = Math.min(1, t / 0.018) * Math.exp(-t / 0.09);
    const wash = Math.min(1, t / 0.12) * Math.exp(-t / 0.32);
    out[i] = lp.run(w) * hit * 1.5 + sheet.run(w) * wash * 0.22;
  }
  if (wood) {
    addPartial(out, sr, 148 + rng() * 40, 0.4, 0.22, 0.012);
    addPartial(out, sr, 305 + rng() * 60, 0.22, 0.14, 0.012);
  }
  const drops = 6 + Math.floor(rng() * 10);
  for (let k = 0; k < drops; k++) {
    bubble(out, sr, 0.05 + rng() ** 1.6 * 0.8, 380 + rng() * 1100, 0.1 + rng() * 0.16, rng);
  }
  fadeEdges(out, sr, 0.004, 0.4);
  return normalize(out, 0.6);
}

/** 贡多拉划桨：桨架木头轻响 → 入水推水 → 出水滴落 */
export function oar(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const noise = pinkNoise(rng);
  const bp = new Biquad('bandpass', sr, 500, 0.8);
  const push = 0.95 + rng() * 0.25;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr - 0.15;
    const x = t / push;
    const e = x > 0 && x < 1 ? Math.sin(Math.PI * x ** 0.7) ** 1.6 : 0;
    if ((i & 31) === 0) bp.set(320 + 900 * Math.max(0, Math.min(1, x)), 0.9);
    out[i] = bp.run(noise()) * e * 1.3;
  }
  for (let k = 0; k < 26; k++) {
    bubble(out, sr, 0.2 + rng() * push, 240 + 700 * rng() ** 2, 0.05 + 0.1 * rng(), rng);
  }
  for (let k = 0; k < 11; k++) {
    bubble(out, sr, push + 0.2 + rng() ** 1.4 * 0.9, 900 + rng() * 1500, 0.04 + 0.07 * rng(), rng);
  }
  // 桨架（forcola）木质吱嘎
  addPartial(out, sr, 410 + rng() * 90, 0.12, 0.07, 0.04);
  addPartial(out, sr, 960 + rng() * 180, 0.06, 0.045, 0.05);
  fadeEdges(out, sr, 0.01, 0.5);
  return normalize(out, 0.55);
}

/** 柴油机：缸爆脉冲列（约 9 Hz × 谐波）经船体与水面低通 */
function diesel(sr: number, n: number, rng: Rng, speed: (x: number) => number): Float32Array {
  const out = new Float32Array(n);
  const wobble = smoothRandom(rng, sr, 0.7);
  const uneven = Array.from({ length: 6 }, () => 0.75 + rng() * 0.5);
  const lp = [new Biquad('lowpass', sr, 230, 0.8), new Biquad('lowpass', sr, 380, 0.7)];
  const hull = new Biquad('peak', sr, 74, 2, 7);
  const deck = new Biquad('peak', sr, 146, 2.2, 5);
  const noise = pinkNoise(rng);
  let phase = 0;
  let cyl = 0;
  for (let i = 0; i < n; i++) {
    phase += (18.5 * speed(i / n) * (1 + 0.02 * (wobble() - 0.5))) / sr;
    if (phase >= 1) {
      phase -= 1;
      cyl = (cyl + 1) % 6;
    }
    const pulse = Math.exp(-phase * 9) * uneven[cyl] - 0.11;
    out[i] = deck.run(hull.run(lp[1].run(lp[0].run(pulse + noise() * 0.35))));
  }
  filterInPlace(out, new Biquad('highpass', sr, 34, 0.7));
  return out;
}

export function engine(sr: number, dur: number, rng: Rng): Float32Array {
  const out = diesel(sr, Math.ceil(dur * sr), rng, () => 1);
  const far = smoothRandom(rng, sr, 0.16);
  for (let i = 0; i < out.length; i++) out[i] *= 0.45 + 0.75 * far();
  normalizeRms(out, 0.12);
  fadeEqualPower(out, sr, 8);
  return out;
}

/** 水上巴士缓缓驶过：响度拱形、转速与音高在经过时略降 */
export function passby(sr: number, dur: number, rng: Rng): Float32Array {
  const base = 1.12 + rng() * 0.15;
  const out = diesel(sr, Math.ceil(dur * sr), rng, (x) => base * (1 - 0.06 / (1 + Math.exp(-(x - 0.5) * 14))));
  const wash = new Biquad('bandpass', sr, 420, 0.6);
  const noise = pinkNoise(rng);
  for (let i = 0; i < out.length; i++) {
    const x = i / out.length;
    const near = Math.sin(Math.PI * x) ** 2.4;
    out[i] = out[i] * near + wash.run(noise()) * near ** 1.6 * 0.12;
  }
  fadeEdges(out, sr, 1.5, 2);
  return normalizeRms(out, 0.13);
}

/** 汽笛：两只略失谐的低音号管，起音迟缓，尾音沿水面拖长 */
export function horn(sr: number, dur: number, rng: Rng, fog: boolean): Float32Array {
  const dry = new Float32Array(Math.ceil(dur * sr));
  const roots = fog ? [mtof(39)] : [mtof(36), mtof(43)];
  const blasts = fog ? [[0.1, 1.6], [2.5, 2.4]] : [[0.1, 4.2 + rng() * 1.2]];
  for (const f0 of roots) {
    for (const [t0, len] of blasts) {
      const detune = 1 + (rng() - 0.5) * 0.004;
      const at = Math.floor(t0 * sr);
      const n = Math.floor((len + 0.5) * sr);
      let phase = rng();
      for (let i = 0; i < n && at + i < dry.length; i++) {
        const t = i / sr;
        const env = Math.min(1, t / 0.45) ** 1.5 * (t > len ? Math.max(0, 1 - (t - len) / 0.5) : 1);
        phase += (f0 * detune * (0.985 + 0.015 * Math.min(1, t / 0.5) - (t > len ? 0.02 * (t - len) : 0))) / sr;
        let v = 0;
        for (let h = 1; h <= 9; h++) v += Math.sin(2 * Math.PI * phase * h + h) / h ** 0.75;
        dry[at + i] += v * env;
      }
    }
  }
  filterInPlace(dry, new Biquad('lowpass', sr, 420, 0.7), new Biquad('lowpass', sr, 700, 0.6));
  const out = diffuseTail(dry, sr, 0.55, 5.5, 420);
  fadeEdges(out, sr, 0.05, 3);
  return normalize(out, 0.7);
}
