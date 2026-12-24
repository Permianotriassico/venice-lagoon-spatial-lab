import type { TimelineEvent } from '../audio/timeline';
import { makeRng } from '../synth/dsp';
import type { Rng } from '../synth/dsp';
import type { AssetSpec } from '../synth/spec';
import { BEAT, BEATS_PER_BAR, DURATION, section, sectionAt } from './form';
import type { SectionId } from './form';
import { CHORDS, chordAt, voiceLead } from './harmony';
import { BASS_SOLO, RHYTHMS, THEME, gaps, improvise, place } from './melody';
import type { Note } from './melody';

export interface ScoreTrack {
  id: number;
  name: string;
  short: string;
  group: 'instrument' | 'ambience';
  layers: { id: string; name: string }[];
  events: TimelineEvent[];
}

export interface Score {
  duration: number;
  tracks: ScoreTrack[];
  assets: AssetSpec[];
}

type TrackMeta = Omit<ScoreTrack, 'events'>;

export const TRACKS: TrackMeta[] = [
  {
    id: 1, name: '原声大贝斯', short: 'Bass', group: 'instrument',
    layers: [{ id: 'pizz', name: '拨弦' }, { id: 'arco', name: '弓弦长音' }],
  },
  {
    id: 2, name: '电钢琴 Rhodes', short: 'Rhodes', group: 'instrument',
    layers: [{ id: 'comp', name: '和声铺底' }, { id: 'fill', name: '旋律与填充' }],
  },
  {
    id: 3, name: '爵士鼓刷', short: 'Brushes', group: 'instrument',
    layers: [
      { id: 'swirl', name: '军鼓刷扫' },
      { id: 'tap', name: '军鼓刷点' },
      { id: 'ride', name: '叮叮镲' },
      { id: 'kick', name: '底鼓与踩镲' },
    ],
  },
  {
    id: 4, name: '次中音萨克斯', short: 'Tenor', group: 'instrument',
    layers: [{ id: 'tone', name: '音色本体' }, { id: 'breath', name: '气声' }],
  },
  {
    id: 5, name: '空心吉他与颤音琴', short: 'Gtr/Vibe', group: 'instrument',
    layers: [{ id: 'guitar', name: '空心吉他' }, { id: 'vibes', name: '颤音琴' }],
  },
  {
    id: 6, name: '天空与岸缘', short: 'Sky', group: 'ambience',
    layers: [
      { id: 'birds', name: '海鸥与水鸟' },
      { id: 'bells', name: '教堂钟声' },
      { id: 'wind', name: '风声' },
    ],
  },
  {
    id: 7, name: '近岸水体', short: 'Water', group: 'ambience',
    layers: [
      { id: 'lap', name: '水波荡漾' },
      { id: 'slap', name: '石岸与木桩拍击' },
      { id: 'oar', name: '贡多拉船桨' },
    ],
  },
  {
    id: 8, name: '远方航道', short: 'Channel', group: 'ambience',
    layers: [{ id: 'engine', name: '水上巴士引擎' }, { id: 'horn', name: '汽笛与雾号' }],
  },
];

export const TRACK_NAMES = TRACKS.map((t) => t.name);

/** 各音箱的声源标定增益，使 8 路在同一距离上响度平衡 */
export const TRACK_TRIM = [1, 1, 1.4, 0.55, 1.4, 1.2, 0.85, 0.9];

const HI = 44100;
const LO = 22050;
const VEL_LAYERS = [0.4, 0.65, 0.9];

class Builder {
  readonly events: TimelineEvent[][] = TRACKS.map(() => []);
  readonly assets = new Map<string, AssetSpec>();

  private asset(spec: AssetSpec): AssetSpec {
    const found = this.assets.get(spec.key);
    if (found) return found;
    this.assets.set(spec.key, spec);
    return spec;
  }

  /** @param t 秒；允许因人性化略早于 0，会被夹到 0 */
  add(
    track: number,
    layerId: string,
    t: number,
    spec: AssetSpec,
    gain: number,
    opts: { dur?: number; release?: number; rate?: number } = {},
  ) {
    const a = this.asset(spec);
    const rate = opts.rate ?? 1;
    const layer = TRACKS[track - 1].layers.findIndex((l) => l.id === layerId);
    if (layer < 0) throw new Error(`音箱 ${track} 没有声源层 ${layerId}`);
    this.events[track - 1].push({
      t: Math.min(Math.max(0, t), DURATION - 1e-3),
      dur: Math.min(opts.dur ?? Infinity, a.dur / rate),
      release: opts.release ?? 0.02,
      layer,
      asset: a.key,
      gain: gain * TRACK_TRIM[track - 1],
      rate,
    });
  }
}

const gauss = (rng: Rng) => (rng() + rng() + rng() - 1.5) / 1.5;

/** 拍 → 秒：八分音符后半拍带轻微摇摆 */
function toSeconds(beat: number, swing = 0.09): number {
  const whole = Math.floor(beat + 1e-6);
  const frac = beat - whole;
  const sw = Math.abs(frac - 0.5) < 0.01 ? frac + swing : frac;
  return (whole + sw) * BEAT;
}

/** 含十六分音符的拍按平直演奏：摇摆只属于八分音符，否则连续十六分会长短不一 */
function swung(notes: Note[], swing: number): (n: Note) => number {
  const straight = new Set<number>();
  for (const { beat } of notes) {
    const frac = beat - Math.floor(beat);
    if (Math.abs(frac - 0.25) < 0.01 || Math.abs(frac - 0.75) < 0.01) straight.add(Math.floor(beat));
  }
  return (n) => toSeconds(n.beat, straight.has(Math.floor(n.beat + 1e-6)) ? 0 : swing);
}

const velLayer = (v: number) =>
  VEL_LAYERS.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));

type Struck = 'bassPizz' | 'rhodes' | 'guitar' | 'vibes';
const STRUCK_DUR: Record<Struck, number> = { bassPizz: 4.2, rhodes: 7.4, guitar: 4.5, vibes: 6 };
/** 频带窄的素材用半采样率，内存减半 */
const STRUCK_SR: Record<Struck, number> = { bassPizz: LO, rhodes: LO, guitar: HI, vibes: HI };

function struck(kind: Struck, midi: number, vel: number): AssetSpec {
  const v = velLayer(vel);
  return { key: `${kind}:${midi}:${v}`, kind, midi, vel: v, sr: STRUCK_SR[kind], dur: STRUCK_DUR[kind] };
}

const beatOf = (id: SectionId, bar = 0) => (section(id).startBar + bar) * BEATS_PER_BAR;
const endBeat = (id: SectionId) => beatOf(id) + section(id).bars * BEATS_PER_BAR;

export function buildScore(): Score {
  const b = new Builder();

  // ============================== 4 主奏萨克斯
  const lead: Note[] = [
    ...place(THEME, beatOf('headA')),
    ...soloTwo(makeRng(404)),
    ...outHead(makeRng(405)),
  ];
  writeLead(b, lead, makeRng(41));

  // ============================== 5 吉他 / 颤音琴 与 2 电钢旋律
  const dialogue = soloOne(makeRng(501));
  const colour = fills(makeRng(502), lead);
  const r5 = makeRng(51);
  const dialogueTime = swung(dialogue.map((d) => d.note), 0.09);
  for (const v of [...dialogue, ...colour]) {
    const { voice, note } = v;
    const t = (dialogue.includes(v) ? dialogueTime(note) : toSeconds(note.beat)) + gauss(r5) * 0.014;
    if (voice === 'rhodes') {
      b.add(2, 'fill', t, struck('rhodes', note.midi, note.vel), note.vel * 0.62, {
        dur: note.dur * BEAT + 0.35,
        release: 0.25,
      });
    } else {
      b.add(5, voice, t, struck(voice, note.midi, note.vel), note.vel * (voice === 'guitar' ? 0.8 : 0.62), {
        dur: voice === 'vibes' ? note.dur * BEAT + 2 : note.dur * BEAT + 0.12,
        release: voice === 'vibes' ? 0.6 : 0.12,
      });
    }
  }

  writeComping(b, makeRng(21));
  writeBass(b, makeRng(11));
  writeDrums(b, makeRng(31));
  writeSky(b, makeRng(61));
  writeWater(b, makeRng(71));
  writeChannel(b, makeRng(81));

  for (const list of b.events) list.sort((x, y) => x.t - y.t);
  return {
    duration: DURATION,
    tracks: TRACKS.map((t, i) => ({ ...t, events: b.events[i] })),
    assets: [...b.assets.values()],
  };
}

// ------------------------------------------------------------------ 主奏

function soloTwo(rng: Rng): Note[] {
  const start = beatOf('solo2');
  // 13 个两小节乐句：由长音起步，音区与密度渐升，第 10–11 句到顶，再回落
  const plan: [keyof typeof RHYTHMS, number, number, number, number][] = [
    ['long', 0.25, 0.4, 0.15, 0.55],
    ['lyrical', 0.35, 0.45, 0.2, 0.58],
    ['triplet', 0.3, 0.5, 0.25, 0.6],
    ['pickup', 0.45, 0.4, 0.25, 0.62],
    ['double', 0.4, 0.55, 0.2, 0.66],
    ['lyrical', 0.6, 0.35, 0.2, 0.64],
    ['running', 0.3, 0.65, 0.2, 0.7],
    ['triplet', 0.55, 0.7, 0.15, 0.74],
    ['double', 0.6, 0.8, 0.15, 0.78],
    ['running', 0.55, 0.92, 0.1, 0.84],
    ['long', 0.98, 0.8, 0.05, 0.9],
    ['triplet', 0.8, 0.45, 0.05, 0.74],
    ['lyrical', 0.5, 0.2, 0.05, 0.56],
  ];
  const out: Note[] = [];
  let prev: number | null = 67;
  plan.forEach(([r, from, to, arch, vel], i) => {
    const phrase = improvise(rng, start + i * 8, RHYTHMS[r], { lo: 55, hi: 77, from, to, arch, vel }, prev);
    prev = phrase[phrase.length - 1].midi;
    out.push(...phrase);
  });
  return out;
}

/** 主题再现：更轻，个别长音前加倚音，最后一音延长 */
function outHead(rng: Rng): Note[] {
  const notes: Note[] = [];
  const src = place(THEME, beatOf('outHead'));
  src.forEach((n, i) => {
    const fade = 1 - 0.25 * (i / src.length);
    const last = i === src.length - 1;
    if (n.dur >= 2 && !last && rng() < 0.6) {
      const { chord } = chordAt(n.beat);
      const above = [1, 2, 3].find((d) => chord.scale.includes((n.midi + d - chord.root + 120) % 12)) ?? 2;
      notes.push({ beat: n.beat, dur: 0.17, midi: n.midi + above, vel: n.vel * 0.7 * fade });
      notes.push({ ...n, beat: n.beat + 0.17, dur: n.dur - 0.17, vel: n.vel * 0.88 * fade });
    } else {
      notes.push({ ...n, dur: last ? 6 : n.dur, vel: n.vel * 0.88 * fade });
    }
  });
  return notes;
}

/** 间隔小于 0.3 拍的音归为一个连奏乐句，整句合成，保证滑音与气息连贯 */
export function groupPhrases(notes: Note[]): Note[][] {
  const phrases: Note[][] = [];
  for (const n of notes) {
    const cur = phrases[phrases.length - 1];
    const prev = cur?.[cur.length - 1];
    if (prev && n.beat - (prev.beat + prev.dur) < 0.3) cur.push(n);
    else phrases.push([n]);
  }
  return phrases;
}

function writeLead(b: Builder, notes: Note[], rng: Rng) {
  const time = swung(notes, 0.07);
  groupPhrases(notes).forEach((phrase, i) => {
    // 民谣式“拖拍”：整句略晚于节拍
    const lag = 0.02 + rng() * 0.035;
    const times = phrase.map((n) => time(n) + gauss(rng) * 0.012);
    const t0 = times[0];
    const rel = phrase.map((n, j) => ({
      t: times[j] - t0,
      d: j < phrase.length - 1 ? times[j + 1] - times[j] : n.dur * BEAT,
      midi: n.midi,
      vel: n.vel,
    }));
    const end = rel[rel.length - 1];
    const dur = end.t + end.d + 0.35;
    for (const part of ['tone', 'breath'] as const) {
      b.add(4, part, t0 + lag, { key: `lead:${i}:${part}`, kind: 'lead', part, notes: rel, sr: HI, dur }, 1);
    }
  });
}

// ------------------------------------------------------------------ 对话与点缀

type Voice = 'rhodes' | 'guitar' | 'vibes';
interface Voiced {
  voice: Voice;
  note: Note;
}

function soloOne(rng: Rng): Voiced[] {
  const start = beatOf('solo1');
  const RANGE: Record<Voice, [number, number]> = { guitar: [57, 79], vibes: [65, 87], rhodes: [67, 86] };
  const plan: [Voice, keyof typeof RHYTHMS, number, number, number][] = [
    ['guitar', 'lyrical', 0.35, 0.5, 0.56],
    ['rhodes', 'answer', 0.5, 0.3, 0.5],
    ['guitar', 'triplet', 0.4, 0.6, 0.6],
    ['rhodes', 'pickup', 0.35, 0.55, 0.55],
    ['guitar', 'double', 0.5, 0.35, 0.62],
    ['rhodes', 'lyrical', 0.3, 0.6, 0.58],
    ['vibes', 'sparse', 0.5, 0.65, 0.55],
    ['rhodes', 'triplet', 0.6, 0.4, 0.58],
    ['vibes', 'triplet', 0.4, 0.75, 0.62],
    ['rhodes', 'running', 0.35, 0.75, 0.62],
    ['vibes', 'double', 0.7, 0.5, 0.62],
    ['rhodes', 'answer', 0.6, 0.35, 0.52],
    ['guitar', 'long', 0.6, 0.25, 0.52],
  ];
  const last: Partial<Record<Voice, number>> = {};
  return plan.flatMap(([voice, r, from, to, vel], i) => {
    const [lo, hi] = RANGE[voice];
    const phrase = improvise(rng, start + i * 8, RHYTHMS[r], { lo, hi, from, to, arch: 0.18, vel }, last[voice] ?? null);
    last[voice] = phrase[phrase.length - 1].midi;
    return phrase.map((note) => ({ voice, note }));
  });
}

/** 主题与 Solo 2 中的应答，以及前奏、间奏、尾奏的零星色彩音 */
function fills(rng: Rng, lead: Note[]): Voiced[] {
  const out: Voiced[] = [];
  const answer = (from: number, to: number, voice: Voice, lo: number, hi: number, vel: number) => {
    const n = 2 + Math.floor(rng() * 2.4);
    const step = rng() < 0.5 ? 0.5 : 0.33;
    const rhythm: [number, number][] = [];
    let at = Math.max(0, to - from - n * step - 0.9) * rng() * 0.6;
    for (let i = 0; i < n && from + at < to - 0.2; i++) {
      const isLast = i === n - 1;
      rhythm.push([at, isLast ? 1.4 : step]);
      at += step;
    }
    if (rhythm.length === 0) return;
    const up = rng() < 0.5;
    for (const note of improvise(rng, from, rhythm, { lo, hi, from: up ? 0.3 : 0.7, to: up ? 0.7 : 0.35, arch: 0, vel }, null)) {
      out.push({ voice, note });
    }
  };

  for (const id of ['headA', 'solo2', 'outHead'] as const) {
    const free = gaps(lead.filter((n) => n.beat >= beatOf(id) && n.beat < endBeat(id)), beatOf(id), endBeat(id), 0.95);
    free.forEach(([from, to], i) => {
      if (rng() > (id === 'outHead' ? 0.6 : 0.8)) return;
      const vib = id === 'outHead' ? true : i % 3 === 2;
      if (vib) answer(from + 0.15, to, 'vibes', 70, 88, 0.42);
      else answer(from + 0.15, to, 'guitar', 60, 78, id === 'solo2' ? 0.52 : 0.46);
    });
  }

  const sprinkle = (id: SectionId, bars: number[], voice: Voice, lo: number, hi: number, vel: number) => {
    for (const bar of bars) {
      const at = beatOf(id, bar) + [0, 1, 1.5, 2][Math.floor(rng() * 4)];
      const r: [number, number][] = rng() < 0.5 ? [[0, 1], [1, 2.5]] : [[0, 0.5], [0.5, 0.5], [1, 2.5]];
      for (const note of improvise(rng, at, r, { lo, hi, from: 0.3 + rng() * 0.3, to: 0.3 + rng() * 0.6, arch: 0, vel }, null)) {
        out.push({ voice, note });
      }
    }
  };
  sprinkle('intro', [5, 8, 11, 13, 16, 18], 'vibes', 70, 89, 0.4);
  sprinkle('interlude', [3, 7, 10, 15, 18, 21], 'vibes', 72, 90, 0.36);
  sprinkle('outro', [0, 2, 4, 6], 'vibes', 72, 89, 0.36);

  // Solo 2：吉他在后半段以轻柔分解和弦托住张力
  for (let bar = 6; bar < 24; bar += 1) {
    if (bar % 2 === 1 && rng() < 0.45) continue;
    const beat = beatOf('solo2', bar);
    const vel = 0.32 + 0.14 * (bar / 24);
    for (const span of CHORDS.filter((c) => c.beat >= beat && c.beat < beat + BEATS_PER_BAR)) {
      const notes = voiceLead(span.chord, null, 63);
      // 半小节的和弦只弹三个音，在换和弦前收住
      const half = span.beats < BEATS_PER_BAR;
      (half ? notes.slice(0, 3) : notes).forEach((midi, i) => {
        const note = half
          ? { beat: span.beat + 0.5 + i * 0.5, dur: 1.4 - i * 0.5, midi, vel }
          : { beat: span.beat + 1 + i * 0.5, dur: 2.4 - i * 0.4, midi, vel };
        out.push({ voice: 'guitar', note });
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ 电钢和声

function compLevel(id: SectionId, bar: number, bars: number): { vel: number; second: number } | null {
  const x = bar / bars;
  switch (id) {
    case 'intro':
      return bar < 3 ? null : { vel: 0.34 + 0.12 * x, second: 0 };
    case 'headA':
      return { vel: 0.46, second: 0.45 };
    case 'solo1':
      return { vel: 0.4, second: 0.5 };
    case 'interlude':
      return bar % 4 === 0 || bar >= 20 ? { vel: 0.3, second: 0 } : null;
    case 'solo2':
      return { vel: 0.46 + 0.26 * Math.sin(Math.PI * Math.min(1, x * 0.75)), second: 0.4 + 0.4 * x };
    case 'outHead':
      return { vel: 0.44 - 0.12 * x, second: 0.35 - 0.3 * x };
    case 'outro':
      return bar < 7 ? { vel: 0.34 - 0.03 * bar, second: 0 } : null;
  }
}

function writeComping(b: Builder, rng: Rng) {
  let prev: number[] | null = null;
  for (const span of CHORDS) {
    const sec = sectionAt(span.beat * BEAT);
    const bar = Math.floor(span.beat / BEATS_PER_BAR) - sec.startBar;
    const lv = compLevel(sec.id, bar, sec.bars);
    if (!lv) continue;
    const notes = voiceLead(span.chord, prev);
    prev = notes;
    const hits: [number, number, number][] = [[0, span.beats, 1]];
    if (span.beats >= 4 && rng() < lv.second) {
      const at = [1.5, 2.5, 3][Math.floor(rng() * 3)];
      hits[0][1] = at;
      hits.push([at, span.beats - at, 0.78]);
    }
    // 间奏的单个和弦延续两小节；下一小节换和弦时不延
    if (sec.id === 'interlude' && chordAt(span.beat + span.beats).chord.symbol === span.chord.symbol) hits[0][1] = 7;
    for (const [at, dur, k] of hits) {
      const t0 = toSeconds(span.beat + at) + gauss(rng) * 0.012;
      const roll = 0.012 + rng() * 0.022;
      notes.forEach((midi, i) => {
        const vel = lv.vel * k * (0.92 + rng() * 0.16) * (i === notes.length - 1 ? 1.08 : 1);
        b.add(2, 'comp', t0 + i * roll, struck('rhodes', midi, vel), vel * 0.5, {
          dur: dur * BEAT - i * roll + 0.05,
          release: 0.3,
        });
      });
    }
  }
}

// ------------------------------------------------------------------ 贝斯

/** 把音级放进贝斯低音区，尽量靠近上一个音 */
function bassNote(pc: number, near: number, lo = 28, hi = 46): number {
  let best = lo;
  let cost = Infinity;
  for (let m = lo; m <= hi; m++) {
    if (((m % 12) + 12) % 12 !== ((pc % 12) + 12) % 12) continue;
    const c = Math.abs(m - near) + Math.max(0, m - 41) * 0.8;
    if (c < cost) {
      cost = c;
      best = m;
    }
  }
  return best;
}

function writeBass(b: Builder, rng: Rng) {
  const pizz = (beat: number, dur: number, midi: number, vel: number) => {
    b.add(1, 'pizz', toSeconds(beat, 0.12) + gauss(rng) * 0.01, struck('bassPizz', midi, vel), vel, {
      dur: dur * BEAT * 0.97,
      release: 0.09,
    });
  };
  const arco = (beat: number, len: number, midi: number, vel: number) => {
    b.add(1, 'arco', beat * BEAT, {
      key: `bassArco:${midi}:${len}`, kind: 'bassArco', midi, len, sr: LO, dur: len + 1.4,
    }, vel);
  };

  // 前奏：C 踏板长音，后半加入零星拨弦
  const intro = beatOf('intro');
  // 最后的 Db 提早收弓，避免与第 18 小节的 D 相撞
  for (const [bar, midi, len] of [
    [1, 36, 7.5], [4, 36, 7.5], [7, 36, 7.5], [10, 36, 7.5], [13, 32, 7.5], [15, 37, 6.5],
  ] as const) {
    arco(intro + bar * 4, len, midi, 0.42);
  }
  for (const [bar, beat, midi, vel] of [
    [5, 2, 43, 0.42], [9, 0, 36, 0.5], [9, 2.5, 43, 0.4], [11, 0, 36, 0.48], [13, 0, 32, 0.55], [14, 2, 39, 0.44],
    [15, 0, 37, 0.55], [16, 2, 44, 0.44], [17, 0, 38, 0.56], [18, 0, 31, 0.6], [18, 2, 43, 0.48],
  ] as const) {
    pizz(intro + bar * 4 + beat, 1.9, midi, vel);
  }

  for (const n of place(BASS_SOLO, beatOf('interlude'))) pizz(n.beat, n.dur, n.midi, n.vel);

  let near = 36;
  for (const id of ['headA', 'solo1', 'solo2', 'outHead', 'outro'] as const) {
    const sec = section(id);
    const spans = CHORDS.filter((c) => c.beat >= beatOf(id) && c.beat < endBeat(id));
    for (const span of spans) {
      const bar = Math.floor(span.beat / 4) - sec.startBar;
      if (id === 'outro' && bar >= 6) break;
      const next = chordAt(span.beat + span.beats).chord;
      const root = bassNote(span.chord.bass, near);
      const target = bassNote(next.bass, root);
      const approach = target + (rng() < 0.6 ? 1 : -1);
      // 半减七用减五度；变化属和弦没有自然五音（会与 b13 相撞），改用 b7
      const fifthPc = span.chord.scale.includes(7) ? 7 : span.chord.tones.includes(6) ? 6 : 10;
      const fifth = bassNote(span.chord.root + fifthPc, root + 4);
      const third = bassNote(span.chord.root + (span.chord.tones.includes(4) ? 4 : 3), root + 3);
      const lift = id === 'solo2' ? bar / sec.bars : 0;
      const v = id === 'outHead' ? 0.68 - 0.1 * (bar / sec.bars) : id === 'outro' ? 0.52 : 0.68 + 0.1 * lift;

      if (span.beats < 4) {
        pizz(span.beat, 1.4, root, v);
        if (rng() < 0.7) pizz(span.beat + 1.5, 0.5, approach, v * 0.72);
      } else if (id === 'solo2' && bar >= 4 && bar < 24) {
        // 慢速四分 walking，偶带三连音跳进
        const line = rng() < 0.5 ? [root, third, fifth, approach] : [root, fifth, third, approach];
        line.forEach((m, i) => {
          const skip = i > 0 && rng() < 0.12 + 0.2 * lift;
          pizz(span.beat + i, skip ? 0.62 : 0.96, m, v * (i % 2 ? 0.88 : 1));
          if (skip) pizz(span.beat + i + 0.67, 0.33, m, v * 0.55);
        });
      } else {
        const r = rng();
        if (id === 'outro' || r < 0.25) {
          pizz(span.beat, 3.2, root, v);
          if (id !== 'outro') pizz(span.beat + 3.5, 0.5, approach, v * 0.66);
        } else if (r < 0.7) {
          pizz(span.beat, 1.9, root, v);
          pizz(span.beat + 2, 1.45, fifth, v * 0.84);
          pizz(span.beat + 3.5, 0.5, approach, v * 0.7);
        } else {
          pizz(span.beat, 1.45, root, v);
          pizz(span.beat + 1.5, 0.5, fifth, v * 0.64);
          pizz(span.beat + 2, 1, third, v * 0.84);
          pizz(span.beat + 3, 0.95, approach, v * 0.76);
        }
      }
      near = target;
    }
  }

  const outro = beatOf('outro');
  arco(outro + 0, 7.5, 36, 0.3);
  arco(outro + 24, 7.5, 36, 0.36);
  arco(outro + 32, 9.5, 36, 0.36);
}

// ------------------------------------------------------------------ 鼓刷

const SWIRL_DUR = 2.3;

function writeDrums(b: Builder, rng: Rng) {
  const pick = (n: number) => Math.floor(rng() * n);
  const hum = (x: number) => gauss(rng) * x;
  const swirl = (t: number, g: number) => {
    const variant = pick(5);
    b.add(3, 'swirl', t, { key: `swirl:${variant}`, kind: 'swirl', variant, sr: HI, dur: SWIRL_DUR }, g, {
      rate: 0.95 + rng() * 0.1,
    });
  };
  const tap = (t: number, g: number) => {
    const variant = pick(5);
    b.add(3, 'tap', t, { key: `tap:${variant}`, kind: 'tap', variant, sr: HI, dur: 0.5 }, g);
  };
  const ride = (t: number, g: number) => {
    const variant = pick(4);
    b.add(3, 'ride', t, { key: `ride:${variant}`, kind: 'ride', variant, sr: HI, dur: 3.2 }, g);
  };
  const swell = (t: number, g: number) => {
    const variant = pick(3);
    b.add(3, 'ride', t, { key: `swell:${variant}`, kind: 'swell', variant, sr: HI, dur: 7 }, g);
  };
  const hat = (t: number, g: number) => {
    const variant = pick(3);
    b.add(3, 'kick', t, { key: `hat:${variant}`, kind: 'hat', variant, sr: HI, dur: 0.25 }, g);
  };
  const kick = (t: number, g: number) => {
    b.add(3, 'kick', t, { key: 'kick:0', kind: 'kick', variant: 0, sr: HI, dur: 0.6 }, g);
  };

  for (const [id, bar, g] of [
    ['intro', 6, 0.35], ['intro', 11, 0.4], ['intro', 17, 0.6],
    ['interlude', 0, 0.4], ['interlude', 7, 0.3], ['interlude', 13, 0.35], ['interlude', 20, 0.6],
    ['solo2', 15, 0.5], ['solo2', 23, 0.55], ['outHead', 21, 0.45], ['outro', 1, 0.35], ['outro', 5, 0.28],
  ] as const) {
    swell(beatOf(id, bar) * BEAT, g);
  }
  // 间奏仅留极轻的刷扫，与水声相融
  for (const bar of [5, 10, 16, 21]) swirl(beatOf('interlude', bar) * BEAT, 0.28);

  for (const id of ['headA', 'solo1', 'solo2', 'outHead'] as const) {
    const sec = section(id);
    for (let bar = 0; bar < sec.bars; bar++) {
      const x = bar / sec.bars;
      const e =
        id === 'headA' ? 0.5 + 0.12 * Math.min(1, bar / 6)
        : id === 'solo1' ? 0.62
        : id === 'solo2' ? 0.6 + 0.38 * Math.sin(Math.PI * Math.min(1, x * 0.72))
        : 0.6 - 0.32 * x;
      const base = beatOf(id, bar);
      const at = (beat: number, swing = 0.14) => toSeconds(base + beat, swing);
      // 刷扫：两拍一圈，首尾相叠
      swirl(at(0) + hum(0.02), 0.62 * e);
      swirl(at(2) + hum(0.02), 0.56 * e);
      if (id === 'headA' && bar < 2) continue;
      tap(at(1) + hum(0.008), 0.5 * e);
      tap(at(3) + hum(0.008), 0.56 * e);
      if (rng() < 0.3 * e) tap(at(3.5) + hum(0.008), 0.24 * e);
      if (rng() < 0.16 * e) tap(at(1.67) + hum(0.008), 0.2 * e);
      hat(at(1), 0.3 * e);
      hat(at(3), 0.3 * e);
      if (rng() < 0.75) kick(at(0) + hum(0.006), 0.42 * e);
      if (rng() < 0.3 * e) kick(at(2.5) + hum(0.006), 0.28 * e);

      const rides = !(id === 'headA' && bar < 8) && !(id === 'outHead' && bar > 15);
      if (rides) {
        for (const [beat, g] of [[0, 0.5], [1, 0.62], [1.67, 0.3], [2, 0.5], [3, 0.62], [3.67, 0.32]] as const) {
          const skip = beat % 1 !== 0;
          if (skip && rng() > 0.35 + 0.5 * e) continue;
          ride(at(beat) + hum(0.008), g * e * (0.85 + rng() * 0.3));
        }
      }
      // 段落末尾的轻过门
      if (bar === sec.bars - 1 && id !== 'outHead') {
        [2, 2.33, 2.67, 3, 3.33, 3.67].forEach((q, i) => tap(at(q), (0.2 + 0.05 * i) * e));
      }
    }
  }
}

// ------------------------------------------------------------------ 环境音

/** 环境层随段落让位：乐队全奏时略退，前奏/间奏/尾奏走到前面 */
function ambience(t: number): number {
  const L: Record<SectionId, number> = {
    intro: 1, headA: 0.62, solo1: 0.6, interlude: 1, solo2: 0.52, outHead: 0.62, outro: 0.95,
  };
  return L[sectionAt(t).id];
}

/** 用若干变体首尾等功率相叠铺满整圈（600 秒环），因此循环点处没有接缝 */
function tile(rng: Rng, dur: number, fade: number, variants: number) {
  const step = dur - fade;
  const n = Math.round(DURATION / step);
  const raw = Array.from({ length: n }, () => 0.93 + rng() * 0.14);
  const scale = raw.reduce((s, r) => s + step / r, 0) / DURATION;
  let t = 0;
  let last = -1;
  return raw.map((r) => {
    const rate = r * scale;
    let variant = Math.floor(rng() * variants);
    if (variant === last) variant = (variant + 1) % variants;
    last = variant;
    const at = t;
    t += step / rate;
    return { t: at, rate, variant };
  });
}

/** 非周期触发：指数分布间隔 + 最小间隔 */
function scatter(rng: Rng, meanGap: (t: number) => number, minGap: number): number[] {
  const out: number[] = [];
  let t = rng() * 6 + 2;
  while (t < DURATION - 1) {
    out.push(t);
    t += minGap - Math.log(1 - rng() * 0.98) * meanGap(t);
  }
  return out;
}

function writeSky(b: Builder, rng: Rng) {
  for (const s of tile(rng, 26, 7, 3)) {
    b.add(6, 'wind', s.t, { key: `wind:${s.variant}`, kind: 'wind', variant: s.variant, sr: HI, dur: 26 },
      0.34 * ambience(s.t) * (0.7 + rng() * 0.6), { rate: s.rate });
  }
  for (const t of scatter(rng, (x) => 11 / ambience(x) ** 2, 5)) {
    const near = 0.3 + 0.7 * rng() ** 1.6;
    if (rng() < 0.68) {
      const variant = Math.floor(rng() * 6);
      b.add(6, 'birds', t, { key: `gull:${variant}`, kind: 'gull', variant, sr: HI, dur: 5 },
        0.5 * near * ambience(t), { rate: 0.9 + rng() * 0.22 });
    } else {
      const variant = Math.floor(rng() * 4);
      b.add(6, 'birds', t, { key: `wader:${variant}`, kind: 'wader', variant, sr: HI, dur: 3.5 },
        0.36 * near * ambience(t), { rate: 0.92 + rng() * 0.16 });
    }
  }
  // 钟声：每组 3–6 下，间隔不等
  for (const [t0, g] of [
    [13, 0.6], [55, 0.45], [121, 0.24], [219, 0.24], [281, 0.62], [322, 0.5], [349, 0.4], [441, 0.2], [512, 0.26], [566, 0.55],
  ] as const) {
    let t = t0 + rng() * 5;
    const n = 3 + Math.floor(rng() * 4);
    for (let i = 0; i < n; i++) {
      const midi = [67, 72, 67, 75, 72][Math.floor(rng() * 5)];
      b.add(6, 'bells', t, { key: `bell:${midi}`, kind: 'bell', midi, sr: LO, dur: 11 }, g * (0.75 + rng() * 0.35));
      t += 2.3 + rng() * 1.3;
    }
  }
}

function writeWater(b: Builder, rng: Rng) {
  for (const s of tile(rng, 21, 5, 4)) {
    b.add(7, 'lap', s.t, { key: `water:${s.variant}`, kind: 'water', variant: s.variant, sr: HI, dur: 21 },
      0.85 * ambience(s.t) * (0.85 + rng() * 0.3), { rate: s.rate });
  }
  for (const t of scatter(rng, () => 3.6, 1.1)) {
    const variant = Math.floor(rng() * 7);
    b.add(7, 'slap', t, { key: `slap:${variant}`, kind: 'slap', variant, sr: HI, dur: 1.6 },
      (0.25 + 0.6 * rng() ** 1.5) * ambience(t), { rate: 0.85 + rng() * 0.35 });
  }
  // 贡多拉经过：一串 3–6 次划桨，由远及近再远去
  for (const t0 of scatter(rng, (x) => 26 / ambience(x), 24)) {
    const n = 3 + Math.floor(rng() * 4);
    let t = t0;
    for (let i = 0; i < n && t < DURATION; i++) {
      const variant = Math.floor(rng() * 5);
      const swell = Math.sin((Math.PI * (i + 1)) / (n + 1));
      b.add(7, 'oar', t, { key: `oar:${variant}`, kind: 'oar', variant, sr: HI, dur: 2.6 },
        0.62 * swell * ambience(t), { rate: 0.92 + rng() * 0.16 });
      t += 2.7 + rng() * 0.9;
    }
  }
}

function writeChannel(b: Builder, rng: Rng) {
  for (const s of tile(rng, 28, 8, 3)) {
    b.add(8, 'engine', s.t, { key: `engine:${s.variant}`, kind: 'engine', variant: s.variant, sr: LO, dur: 28 },
      0.4 * ambience(s.t) * (0.7 + rng() * 0.5), { rate: s.rate });
  }
  for (const t of scatter(rng, (x) => 34 / ambience(x), 38)) {
    const variant = Math.floor(rng() * 3);
    b.add(8, 'engine', t, { key: `passby:${variant}`, kind: 'passby', variant, sr: LO, dur: 34 },
      0.8 * ambience(t) * (0.6 + rng() * 0.4), { rate: 0.94 + rng() * 0.12 });
  }
  for (const [t, kind, g] of [
    [27, 'horn', 0.7], [66, 'foghorn', 0.42], [156, 'horn', 0.3], [262, 'foghorn', 0.34], [297, 'horn', 0.72],
    [336, 'foghorn', 0.66], [356, 'horn', 0.4], [470, 'horn', 0.3], [543, 'foghorn', 0.4], [578, 'horn', 0.6],
  ] as const) {
    const variant = Math.floor(rng() * 2);
    b.add(8, 'horn', t + rng() * 4, { key: `${kind}:${variant}`, kind, variant, sr: LO, dur: 13 }, g);
  }
}
