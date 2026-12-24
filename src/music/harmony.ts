import { BEATS_PER_BAR, SECTIONS } from './form';
import type { SectionId } from './form';

export interface Chord {
  symbol: string;
  root: number;
  /** 斜线低音，默认等于 root */
  bass: number;
  /** 无根音 voicing，相对根音的半音 */
  voicing: number[];
  /** 旋律强拍可用音（相对根音音级） */
  tones: number[];
  scale: number[];
}

type Quality = Pick<Chord, 'voicing' | 'tones' | 'scale'>;

const LYDIAN = [0, 2, 4, 6, 7, 9, 11];
const DORIAN = [0, 2, 3, 5, 7, 9, 10];

const QUALITIES: Record<string, Quality> = {
  'Maj9': { voicing: [4, 7, 11, 14], tones: [4, 7, 11, 2], scale: [0, 2, 4, 7, 9, 11] },
  'Maj9#11': { voicing: [4, 11, 14, 18], tones: [4, 7, 11, 2, 6], scale: LYDIAN },
  'm9': { voicing: [3, 7, 10, 14], tones: [3, 7, 10, 2], scale: DORIAN },
  'm11': { voicing: [3, 10, 14, 17], tones: [3, 7, 10, 2, 5], scale: [0, 2, 3, 5, 7, 10] },
  'm7': { voicing: [3, 7, 10, 17], tones: [3, 7, 10, 5], scale: [0, 3, 5, 7, 10] },
  'm69': { voicing: [3, 7, 9, 14], tones: [3, 7, 9, 2], scale: [0, 2, 3, 5, 7, 9] },
  '13sus': { voicing: [5, 10, 14, 21], tones: [5, 10, 2, 9], scale: [0, 2, 5, 7, 9, 10] },
  '13': { voicing: [4, 10, 14, 21], tones: [4, 10, 2, 9], scale: [0, 2, 4, 7, 9, 10] },
  '7b9': { voicing: [4, 10, 13, 19], tones: [4, 10, 1, 7], scale: [0, 1, 4, 5, 7, 8, 10] },
  '7alt': { voicing: [4, 10, 15, 20], tones: [4, 10, 3, 8], scale: [0, 1, 3, 4, 8, 10] },
  'm7b5': { voicing: [3, 6, 10, 17], tones: [3, 6, 10, 5], scale: [0, 3, 5, 6, 8, 10] },
};

const PC: Record<string, number> = {
  C: 0, Db: 1, D: 2, Eb: 3, E: 4, F: 5, Gb: 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11,
};

export function parseChord(symbol: string): Chord {
  const m = /^([A-G]b?)([^/]+)(?:\/([A-G]b?))?$/.exec(symbol);
  const q = m && QUALITIES[m[2]];
  if (!m || !q) throw new Error(`无法识别的和弦：${symbol}`);
  const root = PC[m[1]];
  return { symbol, root, bass: m[3] ? PC[m[3]] : root, ...q };
}

/** 主题 A（8 小节）、B（8 小节）、A'（6 小节） */
const A = 'Cm11 | AbMaj9#11 | Fm9 | Bb13sus Bb7b9 | EbMaj9 | AbMaj9#11 | Dm7b5 G7alt | Cm9 C7alt';
const A_REPEAT = 'Cm11 | AbMaj9#11 | Fm9 | Bb13sus Bb7b9 | EbMaj9 | AbMaj9#11 | Dm7b5 G7alt | Cm9 G7alt';
const B = 'Fm9 | Bb13 | Gm7 | C7alt | Fm9 | DbMaj9#11 | Dm7b5 | G7alt';
const A2 = 'Cm11 | AbMaj9#11 | EbMaj9/G | DbMaj9#11 | Dm7b5 G7alt | Cm69';

const CHART: Record<SectionId, string> = {
  intro:
    'Cm11 | Cm11 | Cm11 | Cm11 | Cm11 | AbMaj9#11/C | AbMaj9#11/C | DbMaj9#11/C | DbMaj9#11/C | Cm11 | Cm11 | ' +
    'Fm9/C | Fm9/C | AbMaj9#11 | AbMaj9#11 | DbMaj9#11 | DbMaj9#11 | Dm7b5 | G7alt',
  headA: `${A} | ${B} | ${A2}`,
  solo1: `${A_REPEAT} | ${A} | ${B} | Dm7b5 | G7alt | Cm9`,
  interlude:
    'Cm11 | Cm11 | AbMaj9#11 | AbMaj9#11 | Fm9 | Fm9 | DbMaj9#11 | DbMaj9#11 | Cm11 | Cm11 | EbMaj9 | ' +
    'AbMaj9#11 | Dm7b5 | G7alt | Cm11 | Cm11 | Fm9 | DbMaj9#11 | AbMaj9#11 | Dm7b5 | G13sus | G7alt',
  solo2: `${B} | ${A} | ${B} | Dm7b5 | G7alt`,
  outHead: `${A} | ${B} | ${A2} | Cm69`,
  outro:
    'Cm11 | AbMaj9#11 | DbMaj9#11 | Cm11 | Fm9 | DbMaj9#11 | Cm11 | Cm11 | Cm11 | Cm11 | Cm11',
};

export interface ChordSpan {
  /** 全曲绝对拍 */
  beat: number;
  beats: number;
  chord: Chord;
}

export const CHORDS: ChordSpan[] = SECTIONS.flatMap((s) => {
  const bars = CHART[s.id].split('|').map((b) => b.trim().split(/\s+/));
  if (bars.length !== s.bars) throw new Error(`${s.id} 和弦谱应为 ${s.bars} 小节，实际 ${bars.length}`);
  return bars.flatMap((symbols, i) =>
    symbols.map((sym, j) => ({
      beat: (s.startBar + i) * BEATS_PER_BAR + (j * BEATS_PER_BAR) / symbols.length,
      beats: BEATS_PER_BAR / symbols.length,
      chord: parseChord(sym),
    })),
  );
});

export function chordAt(beat: number): ChordSpan {
  let lo = 0;
  let hi = CHORDS.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (CHORDS[mid].beat <= beat + 1e-6) lo = mid;
    else hi = mid - 1;
  }
  return CHORDS[lo];
}

/** 选取与上一个和弦声部移动最小的密集排列 */
export function voiceLead(chord: Chord, prev: number[] | null, center = 61): number[] {
  const pcs = [...new Set(chord.voicing.map((v) => (chord.root + v) % 12))];
  let best: number[] = [];
  let bestCost = Infinity;
  for (let base = 50; base <= 62; base++) {
    if (!pcs.includes(base % 12)) continue;
    const notes = [base];
    const rest = pcs
      .filter((p) => p !== base % 12)
      .map((p) => base + ((p - base + 1200) % 12))
      .sort((a, b) => a - b);
    notes.push(...rest);
    const mean = notes.reduce((a, b) => a + b, 0) / notes.length;
    let cost = Math.abs(mean - center) * 0.8;
    if (notes[1] - notes[0] < 3) cost += 4; // 低声部小二度/大二度会浑浊
    if (prev) for (const n of notes) cost += Math.min(...prev.map((p) => Math.abs(p - n)));
    if (cost < bestCost) {
      bestCost = cost;
      best = notes;
    }
  }
  return best;
}

const inPcs = (pcs: number[], root: number, midi: number) => pcs.includes((((midi - root) % 12) + 12) % 12);
export const isChordTone = (c: Chord, midi: number) => inPcs(c.tones, c.root, midi) || midi % 12 === c.root;
export const isScaleTone = (c: Chord, midi: number) => inPcs(c.scale, c.root, midi) || inPcs(c.tones, c.root, midi);
export { inPcs };
