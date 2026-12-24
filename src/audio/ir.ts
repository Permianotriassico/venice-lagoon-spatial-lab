import { BANDS } from '../core/acoustics';
import type { RoomAcoustics } from '../core/acoustics';
import { Biquad, filterInPlace, makeRng } from '../synth/dsp';

export interface IrRequest {
  sampleRate: number;
  rt60Bands: number[];
  criticalDistance: number;
  mixingTime: number;
}

export const irRequest = (ac: RoomAcoustics, sampleRate: number): IrRequest => ({
  sampleRate,
  rt60Bands: ac.rt60Bands,
  criticalDistance: ac.criticalDistance,
  mixingTime: ac.mixingTime,
});

/** 扩散场双耳相干度：低频两耳相关，高频互不相关 */
function coherence(f: number): number {
  const x = (2 * Math.PI * f * 0.21) / 343;
  return Math.max(0, Math.sin(x) / x);
}

/**
 * 程序化后期混响脉冲响应（双耳、分频带衰减）。
 * 电平按统计声学标定：全指向声源的混响场功率响应 |H(f)|² = 1 / 临界距离²（以 1 m 处直达声为 1），
 * 并去掉混合时间之前已由镜像声源负责的部分。
 * 各频带由同一白噪声滤波而来，因此能量自然正比于带宽，合起来频响平直。
 */
export function generateIr(req: IrRequest): [Float32Array, Float32Array] {
  const { sampleRate: sr, rt60Bands, criticalDistance, mixingTime } = req;
  const length = Math.ceil(Math.min(6, Math.max(...rt60Bands) * 1.15) * sr);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const rng = makeRng(0x7e61ce);
  const onset = Math.floor(mixingTime * sr);
  const ramp = Math.floor(0.012 * sr);
  /** (-1, 1) 均匀噪声的方差 */
  const NOISE_POWER = 1 / 3;

  BANDS.forEach((f, b) => {
    const top = b === BANDS.length - 1;
    const make = () =>
      b === 0
        ? new Biquad('lowpass', sr, f * 1.7)
        : top
          ? new Biquad('highpass', sr, f * 0.71)
          : new Biquad('bandpass', sr, f, 1.1);
    const fl = [make(), make()];
    const fr = [make(), make()];
    const rt = rt60Bands[b];
    const decay = Math.exp(-6.9078 / (rt * sr));
    const c = coherence(f);
    const own = Math.sqrt(1 - c * c);
    const nl = new Float32Array(length);
    const nr = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const l = rng() * 2 - 1;
      const r = c * l + own * (rng() * 2 - 1);
      nl[i] = fl[1].run(fl[0].run(l));
      nr[i] = fr[1].run(fr[0].run(r));
    }
    // Σ e^{-13.8 t/RT} ≈ RT·sr/13.8；以 500 Hz 为基准，高频辐射功率更低（音箱高频成束）
    const energy = (rt * sr) / 13.8155;
    const tilt = 10 ** (-((b - 2) * 0.9) / 20);
    const k = Math.sqrt(1 / (criticalDistance ** 2 * NOISE_POWER * energy)) * tilt;
    let env = decay ** onset;
    for (let i = onset; i < length; i++) {
      const fade = i - onset < ramp ? (i - onset) / ramp : 1;
      left[i] += nl[i] * k * env * fade;
      right[i] += nr[i] * k * env * fade;
      env *= decay;
    }
  });
  const tail = Math.floor(0.05 * sr);
  for (let i = 0; i < tail; i++) {
    left[length - 1 - i] *= i / tail;
    right[length - 1 - i] *= i / tail;
  }
  return [left, right];
}

/** Schroeder 反向积分测 T30 → RT60，供自检使用 */
export function measureRt60(broadband: Float32Array, sr: number): number {
  // RT60 按惯例指 500 Hz–1 kHz 中频段
  const ir = Float32Array.from(broadband);
  filterInPlace(ir, new Biquad('bandpass', sr, 710, 1), new Biquad('bandpass', sr, 710, 1));
  let total = 0;
  for (let i = 0; i < ir.length; i++) total += ir[i] ** 2;
  let rest = total;
  let t5 = -1;
  let t35 = -1;
  for (let i = 0; i < ir.length; i++) {
    const db = 10 * Math.log10(rest / total + 1e-20);
    if (t5 < 0 && db <= -5) t5 = i;
    if (db <= -35) {
      t35 = i;
      break;
    }
    rest -= ir[i] ** 2;
  }
  return t35 < 0 ? NaN : ((t35 - t5) / sr) * 2;
}
