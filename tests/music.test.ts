import { afterEach, describe, expect, it, vi } from 'vitest';
import { BARS, BPM, DURATION, SECTIONS } from '../src/music/form';
import { CHORDS, chordAt, isChordTone, isScaleTone, voiceLead } from '../src/music/harmony';
import { THEME, place } from '../src/music/melody';
import { TRACKS, buildScore } from '../src/music/score';
import { AssetPool } from '../src/synth/assetPool';
import { renderAsset } from '../src/synth/render';
import { peakOf, rmsOf } from '../src/synth/dsp';

const score = buildScore();
const assets = new Map(score.assets.map((a) => [a.key, a]));
const midiOf = (key: string) => Number(key.split(':')[1]);

describe('曲式', () => {
  it('60 BPM、150 小节、正好 600 秒，七段首尾相接', () => {
    expect(BPM).toBe(60);
    expect(BARS).toBe(150);
    expect(DURATION).toBe(600);
    expect(SECTIONS).toHaveLength(7);
    expect(SECTIONS[0].start).toBe(0);
    SECTIONS.forEach((s, i) => expect(s.end).toBe(SECTIONS[i + 1]?.start ?? 600));
  });
  it('段落边界与任务书给出的时间相差不超过 2 秒', () => {
    [0, 75, 165, 270, 360, 465, 555].forEach((t, i) => expect(Math.abs(SECTIONS[i].start - t)).toBeLessThanOrEqual(2));
  });
  it('和弦谱连续覆盖全部 600 拍', () => {
    let beat = 0;
    for (const c of CHORDS) {
      expect(c.beat).toBeCloseTo(beat);
      beat += c.beats;
    }
    expect(beat).toBe(600);
  });
});

describe('编曲', () => {
  const inSection = (track: number, id: string) => {
    const s = SECTIONS.find((x) => x.id === id)!;
    return score.tracks[track - 1].events.filter((e) => e.t >= s.start - 0.05 && e.t < s.end - 0.05);
  };

  it('结果确定：两次生成完全一致', () => {
    expect(buildScore()).toEqual(score);
  });
  it('8 路、5 乐器 + 3 环境音；事件有序、合法、都有素材', () => {
    expect(TRACKS.filter((t) => t.group === 'instrument')).toHaveLength(5);
    expect(TRACKS.filter((t) => t.group === 'ambience')).toHaveLength(3);
    for (const t of score.tracks) {
      expect(t.events.length).toBeGreaterThan(20);
      let prev = 0;
      for (const e of t.events) {
        expect(e.t).toBeGreaterThanOrEqual(prev);
        expect(e.t).toBeLessThan(600);
        expect(e.dur).toBeGreaterThan(0);
        expect(assets.has(e.asset)).toBe(true);
        expect(t.layers[e.layer]).toBeDefined();
        prev = e.t;
      }
      // 每个子层都真的有内容
      t.layers.forEach((_, i) => expect(t.events.some((e) => e.layer === i)).toBe(true));
    }
  });
  it('主奏只在 Head A / Solo 2 / Out-Head 出现，其余段落留白', () => {
    for (const id of ['headA', 'solo2', 'outHead']) expect(inSection(4, id).length).toBeGreaterThan(8);
    for (const id of ['intro', 'solo1', 'interlude', 'outro']) expect(inSection(4, id)).toHaveLength(0);
  });
  it('配器疏密随段落变化：Solo 2 最密，Interlude 明显抽离', () => {
    const rate = (track: number, id: string) => {
      const s = SECTIONS.find((x) => x.id === id)!;
      return inSection(track, id).length / s.bars;
    };
    expect(rate(3, 'interlude')).toBeLessThan(rate(3, 'solo2') * 0.1);
    expect(rate(2, 'interlude')).toBeLessThan(rate(2, 'headA') * 0.5);
    expect(rate(1, 'solo2')).toBeGreaterThan(rate(1, 'headA'));
  });
  it('没有短循环：任意两个 8 小节片段的音符内容都不相同', () => {
    const block = (b: number) =>
      score.tracks.slice(0, 5).flatMap((t) =>
        t.events.filter((e) => e.t >= b * 32 && e.t < b * 32 + 32).map((e) => `${e.asset}@${(e.t - b * 32).toFixed(1)}`),
      ).join();
    const blocks = Array.from({ length: 18 }, (_, i) => block(i));
    expect(new Set(blocks).size).toBe(18);
  });
  it('环境音触发间隔不规则', () => {
    const birds = score.tracks[5].events.filter((e) => e.layer === 0).map((e) => e.t);
    const gaps = birds.slice(1).map((t, i) => t - birds[i]);
    const mean = gaps.reduce((a, b) => a + b) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length);
    expect(birds.length).toBeGreaterThan(15);
    expect(sd / mean).toBeGreaterThan(0.35);
  });
  it('连续环境层在循环点首尾相叠，没有空洞', () => {
    for (const [track, layer] of [[6, 2], [7, 0], [8, 0]]) {
      const ev = score.tracks[track - 1].events.filter((e) => e.layer === layer && e.dur > 15 && !e.asset.startsWith('passby'));
      expect(ev[0].t).toBe(0);
      ev.forEach((e, i) => {
        const next = ev[i + 1]?.t ?? 600;
        expect(e.t + e.dur - next).toBeGreaterThan(3);
      });
    }
  });
});

describe('音高内容', () => {
  it('主题旋律的强拍长音落在和弦延展音或音阶内', () => {
    const start = SECTIONS[1].startBar * 4;
    const long = place(THEME, start).filter((n) => n.dur >= 1);
    const bad = long.filter((n) => !isChordTone(chordAt(n.beat).chord, n.midi) && !isScaleTone(chordAt(n.beat).chord, n.midi));
    expect(bad).toEqual([]);
  });
  it('音域合理：萨克斯 Ab2–E5 附近，贝斯 E1 以上', () => {
    for (const a of score.assets) {
      if (a.kind === 'lead') for (const n of a.notes) expect(n.midi >= 44 && n.midi <= 78).toBe(true);
      if (a.kind === 'bassPizz') expect(a.midi).toBeGreaterThanOrEqual(28);
      if (a.kind === 'guitar') expect(a.midi >= 40 && a.midi <= 88).toBe(true);
    }
  });
  it('乐句之间有呼吸：没有超过 9 秒的连续长句', () => {
    for (const a of score.assets) if (a.kind === 'lead') expect(a.dur).toBeLessThan(9);
  });
  it('即兴与点缀的音符至少 95% 属于当时的和弦音阶', () => {
    let total = 0;
    let inside = 0;
    for (const e of [...score.tracks[4].events, ...score.tracks[1].events.filter((x) => x.layer === 1)]) {
      const c = [chordAt(e.t), chordAt(e.t + 0.6)];
      total++;
      if (c.some((x) => isScaleTone(x.chord, midiOf(e.asset)) || x.chord.voicing.some((v) => (x.chord.root + v - midiOf(e.asset)) % 12 === 0))) inside++;
    }
    expect(inside / total).toBeGreaterThan(0.95);
  });
  it('电钢和声不会延音压进下一个不同的和弦', () => {
    for (const e of score.tracks[1].events.filter((x) => x.layer === 0)) {
      const span = chordAt(e.t + 0.1);
      const end = span.beat + span.beats;
      if (e.t + e.dur > end + 0.3) expect(chordAt(end).chord.symbol).toBe(span.chord.symbol);
    }
  });
  it('Solo 2 的吉他分解和弦在半小节换和弦前收住', () => {
    const s = SECTIONS.find((x) => x.id === 'solo2')!;
    const halves = CHORDS.filter((c) => c.beats === 2 && c.beat >= (s.startBar + 6) * 4 && c.beat < (s.startBar + 24) * 4);
    let seen = 0;
    for (const c of halves) {
      const inside = score.tracks[4].events.filter((e) => e.layer === 0 && e.t > c.beat - 0.05 && e.t < c.beat + 1.95);
      // 整小节的分解和弦单音长 1.7–2.5 秒，放进半小节就会压进下一个和弦
      for (const e of inside) expect(e.dur).toBeLessThan(1.6);
      // 半小节分解和弦的首音：第 0.5 拍起、长约 1.5 秒
      if (inside.some((e) => Math.abs(e.t - c.beat - 0.55) < 0.12 && Math.abs(e.dur - 1.52) < 0.01)) seen++;
    }
    // 第 14 小节必弹，两个半小节各一次；第 11、15 小节可能随机省略
    expect(seen).toBeGreaterThanOrEqual(2);
  });
  it('变化属和弦上，贝斯不在前三拍弹自然五音', () => {
    for (const e of score.tracks[0].events.filter((x) => x.layer === 0)) {
      const c = chordAt(e.t + 0.05);
      const inBar = e.t + 0.05 - c.beat;
      const id = SECTIONS.find((s) => e.t < s.end)!.id;
      if (!c.chord.symbol.endsWith('7alt') || c.beats < 4 || inBar > 2.9 || id === 'interlude' || id === 'intro') continue;
      expect((midiOf(e.asset) - c.chord.root + 120) % 12).not.toBe(7);
    }
  });
  it('含十六分音符的拍不加摇摆，相邻音间隔均匀', () => {
    const start = SECTIONS.find((s) => s.id === 'solo2')!.startBar * 4;
    // 第 5 句 double：0.5、0.75、1、1.25、1.5 拍
    const phrase = score.assets.find((a) => a.kind === 'lead' && a.notes.length >= 5 && score.tracks[3].events.some((e) => e.asset === a.key && Math.abs(e.t - (start + 32.5)) < 0.15));
    expect(phrase?.kind).toBe('lead');
    if (phrase?.kind !== 'lead') return;
    for (let i = 1; i < 5; i++) expect(Math.abs(phrase.notes[i].t - phrase.notes[i - 1].t - 0.25)).toBeLessThan(0.05);
  });
  it('和声声部连接平滑：平均每声部移动小于 3 个半音', () => {
    let prev: number[] | null = null;
    let move = 0;
    let n = 0;
    for (const c of CHORDS) {
      const v = voiceLead(c.chord, prev);
      expect(v.length).toBeGreaterThanOrEqual(3);
      if (prev) for (const x of v) { move += Math.min(...prev.map((p) => Math.abs(p - x))); n++; }
      prev = v;
    }
    expect(move / n).toBeLessThan(3);
  });
});

describe('合成', () => {
  const byKind = new Map(score.assets.map((a) => [a.kind + ('part' in a ? a.part : ''), a]));
  it.each([...byKind])('%s：单声道、有限、不削波、首尾归零', (_, spec) => {
    const pcm = renderAsset(spec);
    expect(pcm).toBeInstanceOf(Float32Array);
    expect(pcm.length).toBe(Math.ceil(spec.dur * spec.sr));
    expect(pcm.every(Number.isFinite)).toBe(true);
    expect(peakOf(pcm)).toBeLessThanOrEqual(1);
    expect(rmsOf(pcm)).toBeGreaterThan(1e-4);
    expect(Math.abs(pcm[0])).toBeLessThan(0.03);
    expect(Math.abs(pcm[pcm.length - 1])).toBeLessThan(0.005);
  });
  it.each(['bassPizz', 'rhodes', 'guitar', 'vibes'] as const)('%s 音准误差小于 6 音分', (kind) => {
    const notes = score.assets.filter((a) => a.kind === kind) as { midi: number }[] & typeof score.assets;
    for (const spec of [notes[0], notes[Math.floor(notes.length / 2)]]) {
      const { midi } = spec as unknown as { midi: number };
      const pcm = renderAsset(spec);
      expect(Math.abs(cents(pcm, spec.sr, 440 * 2 ** ((midi - 69) / 12)))).toBeLessThan(6);
    }
  });
});

describe('素材池', () => {
  afterEach(() => vi.unstubAllGlobals());
  /** 前 broken 个线程一收到任务就报错，其余正常回复 */
  const setup = (broken: number) => {
    let made = 0;
    class FakeWorker {
      onmessage: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      dead = false;
      readonly bad = made++ < broken;
      postMessage(m: { id: number }) {
        queueMicrotask(() => {
          if (this.dead) return;
          if (this.bad) this.onerror?.({ message: '加载失败' });
          else this.onmessage?.({ data: { id: m.id, data: [new Float32Array(1), new Float32Array(1)] } });
        });
      }
      terminate() { this.dead = true; }
    }
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('navigator', { hardwareConcurrency: 4 });
    return new AssetPool([]);
  };
  const req = {} as Parameters<AssetPool['ir']>[0];

  it('一个线程失效后，后续任务由其余线程完成', async () => {
    const pool = setup(1);
    const got = await Promise.allSettled([pool.ir(req), pool.ir(req), pool.ir(req), pool.ir(req)]);
    expect(got.map((r) => r.status).sort()).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'rejected']);
  });
  it('全部线程失效时报错，而不是永远等待', async () => {
    const pool = setup(2);
    const got = await Promise.allSettled([pool.ir(req), pool.ir(req), pool.ir(req)]);
    expect(got.every((r) => r.status === 'rejected')).toBe(true);
    await expect(pool.ir(req)).rejects.toThrow('全部失效');
  });
});

/** 在目标频率附近做细分 DTFT，返回峰值偏离的音分 */
function cents(pcm: Float32Array, sr: number, f0: number): number {
  const from = Math.floor(0.15 * sr);
  const n = Math.min(pcm.length - from, Math.floor(1.8 * sr));
  let best = 0;
  let bestP = 0;
  for (let c = -30; c <= 30; c++) {
    const w = (2 * Math.PI * f0 * 2 ** (c / 1200)) / sr;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
      re += pcm[from + i] * h * Math.cos(w * i);
      im += pcm[from + i] * h * Math.sin(w * i);
    }
    const p = re * re + im * im;
    if (p > bestP) {
      bestP = p;
      best = c;
    }
  }
  return best;
}
