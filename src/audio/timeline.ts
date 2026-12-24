/** 时间轴数学与前瞻调度的纯逻辑。绝对时间 = 循环次数 × 时长 + 曲内位置。 */

export interface TimelineEvent {
  /** 曲内开始时间（秒），0 <= t < duration */
  t: number;
  /** 发声长度（秒），到点后按 release 淡出；可以越过循环边界 */
  dur: number;
  release: number;
  layer: number;
  asset: string;
  gain: number;
  rate: number;
}

export interface ScheduledEvent {
  ev: TimelineEvent;
  /** 绝对开始时间 */
  at: number;
  /** 从素材的第几秒开始播放（按时间轴秒数计，未乘 rate） */
  offset: number;
}

export const wrapTime = (t: number, duration: number) => {
  const r = ((t % duration) + duration) % duration;
  return r >= duration ? 0 : r;
};

/** 第一个 t >= x 的下标 */
export function lowerBound(events: readonly { t: number }[], x: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].t < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 收集绝对时间窗 [from, to) 内开始的事件，自动跨越循环边界 */
export function collectEvents(
  events: readonly TimelineEvent[],
  duration: number,
  from: number,
  to: number,
): ScheduledEvent[] {
  const out: ScheduledEvent[] = [];
  if (to <= from || events.length === 0) return out;
  for (let loop = Math.floor(from / duration); loop * duration < to; loop++) {
    const base = loop * duration;
    for (let i = lowerBound(events, from - base); i < events.length; i++) {
      const at = base + events[i].t;
      if (at >= to) break;
      out.push({ ev: events[i], at, offset: 0 });
    }
  }
  return out;
}

/**
 * 从绝对时间 abs 起播时，找出已经开始、仍在发声的事件，并给出续播偏移。
 * 已循环过（abs >= duration）时，包括上一圈末尾越过循环点的余音；首圈开头之前没有声音，不补。
 */
export function activeEvents(
  events: readonly TimelineEvent[],
  duration: number,
  abs: number,
): ScheduledEvent[] {
  const pos = wrapTime(abs, duration);
  const out: ScheduledEvent[] = [];
  if (abs >= duration) {
    for (const ev of events) {
      const offset = pos + duration - ev.t;
      if (ev.dur > offset) out.push({ ev, at: abs, offset });
    }
  }
  for (const ev of events) {
    if (ev.t >= pos) break;
    if (ev.t + ev.dur > pos) out.push({ ev, at: abs, offset: pos - ev.t });
  }
  return out;
}

export function formatTime(t: number): string {
  const s = Math.floor(t);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
