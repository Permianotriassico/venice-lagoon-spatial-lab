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
