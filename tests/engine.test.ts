import { describe, expect, it } from 'vitest';
import { fileEvents } from '../src/audio/SpatialAudioEngine';
import { SpatialScene, rebase } from '../src/audio/SpatialScene';
import { LimiterCore } from '../src/audio/limiterCore';
import { crossfeedGains } from '../src/audio/outputStage';
import { activeEvents, collectEvents, formatTime, wrapTime } from '../src/audio/timeline';
import type { TimelineEvent } from '../src/audio/timeline';
import { REFLECTION_PATHS, directionFromYaw, distance, offAxisAngle, roomAcoustics } from '../src/core/acoustics';
import { audibleFrom } from '../src/core/lab';
import { DEFAULT_ROOM, LAYOUT_PRESETS, buildPreset, exportLayout, importLayout } from '../src/core/layouts';
import type { LayoutPresetId } from '../src/core/layouts';
import { TRACK_NAMES, buildScore } from '../src/music/score';

// ---- 仅记录结构的假 AudioContext

class FakeParam {
  events: [string, number, number][] = [];
  value = 0;
  setValueAtTime(v: number, t: number) { this.value = v; this.events.push(['set', v, t]); }
  setTargetAtTime(v: number, t: number) { this.value = v; this.events.push(['target', v, t]); }
  cancelScheduledValues() {}
}
class FakeNode {
  [k: string]: unknown;
  channelCount = 2;
  channelCountMode = 'max';
  outputs: FakeNode[] = [];
  constructor(readonly kind: string, params: string[]) {
    for (const p of params) this[p] = new FakeParam();
  }
  connect(n: FakeNode) { this.outputs.push(n); return n; }
  disconnect() { this.outputs = []; }
}
const fakeContext = () => {
  const nodes: FakeNode[] = [];
  const make = (kind: string, params: string[]) => () => {
    const n = new FakeNode(kind, params);
    nodes.push(n);
    return n;
  };
  return {
    nodes,
    ctx: {
      createGain: make('gain', ['gain']),
      createDelay: make('delay', ['delayTime']),
      createBiquadFilter: make('biquad', ['frequency', 'gain', 'Q']),
      createPanner: make('panner', ['positionX', 'positionY', 'positionZ', 'orientationX', 'orientationY', 'orientationZ']),
    } as unknown as BaseAudioContext,
  };
};

describe('空间场景图', () => {
  const { ctx, nodes } = fakeContext();
  const scene = new SpatialScene(ctx, 8, 0.0066);
  const inputs = scene.speakers.map((s) => s.input as unknown as FakeNode);

  it('8 路输入全部强制单声道', () => {
    expect(inputs).toHaveLength(8);
    for (const n of inputs) {
      expect(n.channelCount).toBe(1);
      expect(n.channelCountMode).toBe('explicit');
    }
  });
  it('每只音箱：1 路 HRTF 直达 + 6 路 HRTF 一阶反射 + 4 路墙角反射', () => {
    const p = nodes.filter((n) => n.kind === 'panner');
    expect(p).toHaveLength(8 * (1 + REFLECTION_PATHS.length));
    expect(p.filter((n) => n.panningModel === 'HRTF')).toHaveLength(8 * 7);
    expect(p.every((n) => n.distanceModel === 'inverse')).toBe(true);
  });
  it('墙角反射与混响补偿 HRTF 处理延迟，不会早于直达声', () => {
    const layout = buildPreset('stage', DEFAULT_ROOM);
    scene.apply(layout, roomAcoustics(DEFAULT_ROOM), layout.listener, 0, true);
    scene.speakers.forEach((ch, i) => {
      const flight = distance(layout.speakers[i], layout.listener) / 343;
      expect(ch.lateDelay.delayTime.value).toBeCloseTo(flight + 0.0066);
      ch.reflections.forEach((r) => expect(r.delay.delayTime.value - r.align).toBeGreaterThan(flight));
      expect(ch.reflections.map((r) => r.align)).toEqual([0, 0, 0, 0, 0, 0, 0.0066, 0.0066, 0.0066, 0.0066]);
    });
  });
  it('拖拽更新只使用平滑自动化，不产生阶跃', () => {
    const layout = buildPreset('stage', DEFAULT_ROOM);
    const ac = roomAcoustics(DEFAULT_ROOM);
    scene.apply(layout, ac, layout.listener, 0, true);
    const params = nodes.flatMap((n) => Object.values(n).filter((v): v is FakeParam => v instanceof FakeParam));
    params.forEach((p) => (p.events = []));
    layout.speakers[0].x += 0.3;
    scene.apply(layout, ac, layout.listener, 1, false);
    const kinds = new Set(params.flatMap((p) => p.events.map((e) => e[0])));
    expect([...kinds]).toEqual(['target']);
  });
  it('dispose 断开所有节点', () => {
    scene.dispose();
    expect(nodes.every((n) => n.outputs.length === 0)).toBe(true);
  });
});

it('rebase 保持声源相对听者的几何关系', () => {
  const from = { x: 3, y: 5, z: 1.2, yaw: 40 };
  const to = { x: 7, y: 2, z: 1.6, yaw: 290 };
  const src = { x: 1, y: 1, z: 2 };
  const moved = rebase(src, from, to);
  expect(distance(moved, to)).toBeCloseTo(distance(src, from));
  expect(offAxisAngle(to, directionFromYaw(to.yaw), moved)).toBeCloseTo(offAxisAngle(from, directionFromYaw(from.yaw), src));
  // 左右不能翻转
  const side = (l: typeof from, s: typeof src) => {
    const f = directionFromYaw(l.yaw);
    return Math.sign(f.x * (s.y - l.y) - f.y * (s.x - l.x));
  };
  expect(side(to, moved)).toBe(side(from, src));
});

describe('时间轴', () => {
  const ev = (t: number, dur = 1): TimelineEvent => ({ t, dur, release: 0, layer: 0, asset: `${t}`, gain: 1, rate: 1 });
  const events = [ev(0), ev(1), ev(5, 3), ev(9.5, 2)];

  it('wrapTime 与 formatTime 边界', () => {
    expect(wrapTime(600, 600)).toBe(0);
    expect(wrapTime(601.5, 600)).toBeCloseTo(1.5);
    expect(wrapTime(-1, 600)).toBe(599);
    expect(wrapTime(-1e-18, 600)).toBeLessThan(600);
    expect(formatTime(599.99)).toBe('09:59');
    expect(formatTime(600)).toBe('10:00');
  });
  it('跨越循环边界时事件按绝对时间衔接，不漏不重', () => {
    const got = collectEvents(events, 10, 9, 21.5).map((s) => s.at);
    expect(got).toEqual([9.5, 10, 11, 15, 19.5, 20, 21]);
  });
  it('逐块调度与一次性调度结果一致', () => {
    const all = collectEvents(events, 10, 0, 50).map((s) => s.at);
    const chunks: number[] = [];
    for (let t = 0; t < 50; t += 0.37) chunks.push(...collectEvents(events, 10, t, Math.min(50, t + 0.37)).map((s) => s.at));
    expect(chunks).toEqual(all);
  });
  it('跳转到音符中段时给出续播偏移', () => {
    expect(activeEvents(events, 10, 6.5).map((s) => [s.ev.t, s.offset])).toEqual([[5, 1.5]]);
    expect(activeEvents(events, 10, 5)).toEqual([]);
  });
  it('循环后暂停再继续：补上越过循环点的余音；首圈开头不补', () => {
    // 9.5 起、长 2 秒的事件会响到下一圈的 1.5
    expect(activeEvents(events, 10, 11.2).map((s) => [s.ev.t, s.at])).toEqual([[9.5, 11.2], [1, 11.2]]);
    expect(activeEvents(events, 10, 11.2)[0].offset).toBeCloseTo(1.7);
    expect(activeEvents(events, 10, 1.2).map((s) => s.ev.t)).toEqual([1]);
    expect(activeEvents(events, 10, 11.6).map((s) => s.ev.t)).toEqual([1]);
  });
  it('实际乐谱中确有越过循环点的环境音，继续播放时能接上', () => {
    const { tracks, duration } = buildScore();
    const tails = tracks.flatMap((t) => activeEvents(t.events, duration, duration + 0.5).filter((s) => s.ev.t > duration / 2));
    expect(tails.length).toBeGreaterThan(0);
    for (const s of tails) expect(s.offset).toBeCloseTo(duration + 0.5 - s.ev.t);
  });
  it('本地文件首尾相接铺满时间轴，略短的长分轨不会在末尾闪回', () => {
    const short = fileEvents(170, 600);
    expect(short.map((e) => e.t)).toEqual([0, 170, 340, 510]);
    expect(short[3].dur).toBe(90);
    expect(fileEvents(599.8, 600)).toHaveLength(1);
    expect(fileEvents(700, 600)[0].dur).toBe(600);
  });
});

describe('砖墙限制器', () => {
  const run = (gen: (i: number) => number, n = 44100) => {
    const lim = new LimiterCore(44100);
    const src = Float32Array.from({ length: n }, (_, i) => gen(i));
    const out = new Float32Array(n);
    let peak = 0;
    for (let i = 0; i + 128 <= n; i += 128) {
      const l = src.slice(i, i + 128);
      const r = l.map((v) => v * 0.5);
      peak = Math.max(peak, lim.process(l, r).outL);
      out.set(l, i);
    }
    return { lim, src, out, peak };
  };
  const CEIL = 10 ** (-1 / 20);

  it('任何输入都不超过 -1 dBFS', () => {
    let s = 7;
    const noise = () => ((s = (s * 48271) % 2147483647) / 2147483647) * 2 - 1;
    for (const gen of [
      (i: number) => 8 * Math.sin(i * 0.05),
      () => 4 * noise(),
      (i: number) => (i % 5000 === 0 ? 20 : 0),
      (i: number) => (i % 9000 < 4500 ? 6 : 0.1) * Math.sin(i * 0.3),
    ]) {
      expect(run(gen).peak).toBeLessThanOrEqual(CEIL + 1e-7);
    }
  });
  it('低于上限的信号原样通过（仅延迟）', () => {
    const { lim, src, out } = run((i) => 0.7 * Math.sin(i * 0.05), 8192);
    for (let i = lim.lookahead; i < 8000; i++) expect(out[i]).toBeCloseTo(src[i - lim.lookahead], 5);
  });
  it('起控由前瞻平滑完成，不靠末端硬削', () => {
    const { out } = run((i) => (i < 20043 ? 0.5 : 3) * Math.sin(i * 0.05)); // 在过零点处突增，信号本身连续
    let jump = 0;
    for (let i = 1; i < out.length; i++) jump = Math.max(jump, Math.abs(out[i] - out[i - 1]));
    // 输出斜率不超过输入斜率（3 × 0.05）
    expect(jump).toBeLessThan(0.15);
    // 硬削波会让相邻样本同时停在上限
    let flat = 0;
    for (let i = 1; i < out.length; i++) if (Math.abs(out[i]) >= CEIL - 1e-6 && out[i] === out[i - 1]) flat++;
    expect(flat).toBe(0);
  });
  it('非有限输入不会破坏后续输出', () => {
    const { out } = run((i) => (i === 500 ? NaN : i === 900 ? Infinity : 0.5 * Math.sin(i * 0.05)));
    expect(out.every(Number.isFinite)).toBe(true);
    expect(Math.max(...out.slice(20000, 21000))).toBeGreaterThan(0.45);
  });
});

describe('布局', () => {
  it.each(Object.keys(LAYOUT_PRESETS) as LayoutPresetId[])('预设 %s：8 只音箱都在房内且互不重叠', (id) => {
    for (const room of [DEFAULT_ROOM, { ...DEFAULT_ROOM, length: 5, width: 4.5, height: 2.5 }]) {
      const l = buildPreset(id, room);
      expect(l.speakers.map((s) => s.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      l.speakers.forEach((s, i) => {
        expect(s.x).toBeGreaterThan(0);
        expect(s.x).toBeLessThan(room.length);
        expect(s.y).toBeLessThan(room.width);
        expect(s.z).toBeLessThan(room.height);
        for (const o of l.speakers.slice(i + 1)) expect(distance(s, o)).toBeGreaterThan(0.4);
      });
    }
  });
  it('八边形布局到听者等距', () => {
    const l = buildPreset('octagon', DEFAULT_ROOM);
    const d = l.speakers.map((s) => distance(s, l.listener));
    expect(Math.max(...d) - Math.min(...d)).toBeLessThan(0.01);
  });
  it('JSON 导出再导入完全还原', () => {
    const l = buildPreset('gallery', { ...DEFAULT_ROOM, length: 12.3, preset: 'hall' });
    l.speakers[2].gainDb = -7.5;
    l.speakers[2].coneOuterGain = 0.4;
    l.listener.yaw = 123;
    expect(importLayout(exportLayout(l, TRACK_NAMES))).toEqual(l);
  });
  it('导入只含 (x, y, z, yaw, gain) 的最小文件时补全指向性', () => {
    const l = JSON.parse(exportLayout(buildPreset('stage', DEFAULT_ROOM), TRACK_NAMES));
    for (const s of l.speakers) for (const k of ['coneInnerAngle', 'coneOuterAngle', 'coneOuterGain', 'name']) delete s[k];
    expect(importLayout(JSON.stringify(l)).speakers[0].coneInnerAngle).toBe(90);
  });
  it('拒绝损坏的文件，并把越界坐标收回房内', () => {
    expect(() => importLayout('{')).toThrow('JSON');
    expect(() => importLayout('{"room":{}}')).toThrow();
    const ok = JSON.parse(exportLayout(buildPreset('stage', DEFAULT_ROOM), TRACK_NAMES));
    ok.speakers[0].x = 99;
    expect(importLayout(JSON.stringify(ok)).speakers[0].x).toBeLessThan(10);
    ok.speakers[0].x = 'abc';
    expect(() => importLayout(JSON.stringify(ok))).toThrow('speakers[0].x');
    ok.speakers.pop();
    expect(() => importLayout(JSON.stringify(ok))).toThrow('8');
  });
});

it('2.0 音箱串扰：收窄左右差，但任何相位差下都不颠倒方向', () => {
  for (const amount of [0, 0.25, 0.5, 1]) {
    const { direct, cross } = crossfeedGains(amount);
    for (let phase = 0; phase <= 360; phase += 15) {
      // 左声道 0.7∠phase，右声道 1∠0
      const re = 0.7 * Math.cos((phase * Math.PI) / 180);
      const im = 0.7 * Math.sin((phase * Math.PI) / 180);
      const left = Math.hypot(direct * re + cross, direct * im);
      const right = Math.hypot(direct + cross * re, cross * im);
      expect(right).toBeGreaterThan(left);
    }
  }
  expect(crossfeedGains(0)).toEqual({ direct: 1, cross: 0 });
});

it('独奏与静音逻辑', () => {
  const off = Array(8).fill(false);
  const only = (i: number) => off.map((_, j) => j === i);
  expect(audibleFrom(off, off).every(Boolean)).toBe(true);
  for (let i = 0; i < 8; i++) expect(audibleFrom(off, only(i))).toEqual(only(i));
  expect(audibleFrom(only(3), only(3)).some(Boolean)).toBe(false);
});
