/** 所有 AudioParam 写入都经过这里，保证不会出现阶跃（除非该支路此刻静音） */
export type ParamWriter = (p: AudioParam, value: number) => void;

export const smoothWriter =
  (time: number, tau: number): ParamWriter =>
  (p, v) => {
    p.setTargetAtTime(v, time, tau);
  };

export const instantWriter =
  (time: number): ParamWriter =>
  (p, v) => {
    p.cancelScheduledValues(0);
    p.setValueAtTime(v, time);
  };

/**
 * 每 128 个样本更新一次即可的参数。声像器或 listener 的位置参数只要有逐样本自动化，
 * 浏览器就会为每个声像器逐样本重算角度、距离和指向锥，拖动时音频线程超时，输出断音成爆音。
 * 用于 listener 和 80 路反射声：平滑由 smoothWriter 负责，实测不增加拉链噪声。
 */
export function blockRate(...params: (AudioParam | undefined)[]) {
  for (const p of params) if (p) p.automationRate = 'k-rate';
}

/** 取消 t 之后的自动化，并停在 t 时刻的瞬时值（可能正处在曲线中途），供后续平滑接续 */
export function holdParam(p: AudioParam, t: number) {
  if (typeof p.cancelAndHoldAtTime === 'function') {
    p.cancelAndHoldAtTime(t);
  } else {
    const v = p.value;
    p.cancelScheduledValues(0);
    p.setValueAtTime(v, t);
  }
}

/** 等功率淡入/淡出曲线 */
const N = 33;
export const FADE_IN = Float32Array.from({ length: N }, (_, i) => Math.sin((i / (N - 1)) * (Math.PI / 2)));
export const FADE_OUT = Float32Array.from({ length: N }, (_, i) => Math.cos((i / (N - 1)) * (Math.PI / 2)));
FADE_OUT[N - 1] = 0;
