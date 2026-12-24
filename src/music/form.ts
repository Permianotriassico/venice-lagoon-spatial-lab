/** 曲式：60 BPM、4/4、150 小节 = 600 秒 */
export const BPM = 60;
export const BEATS_PER_BAR = 4;
export const BARS = 150;
export const BEAT = 60 / BPM;
export const DURATION = BARS * BEATS_PER_BAR * BEAT;

export type SectionId = 'intro' | 'headA' | 'solo1' | 'interlude' | 'solo2' | 'outHead' | 'outro';

export interface Section {
  id: SectionId;
  name: string;
  hint: string;
  startBar: number;
  bars: number;
  /** 起始秒 */
  start: number;
  end: number;
}

const DEFS: [SectionId, string, string, number][] = [
  ['intro', 'Intro', '泻湖薄雾', 19],
  ['headA', 'Head A', '主题呈现', 22],
  ['solo1', 'Solo 1', '吉他/颤音琴与电钢对话', 27],
  ['interlude', 'Interlude', '水面与低音独白', 22],
  ['solo2', 'Solo 2', '萨克斯即兴推升', 26],
  ['outHead', 'Out-Head', '主题再现', 23],
  ['outro', 'Outro', '余韵与循环', 11],
];

export const SECTIONS: Section[] = (() => {
  let bar = 0;
  return DEFS.map(([id, name, hint, bars]) => {
    const s = {
      id,
      name,
      hint,
      startBar: bar,
      bars,
      start: bar * BEATS_PER_BAR * BEAT,
      end: (bar + bars) * BEATS_PER_BAR * BEAT,
    };
    bar += bars;
    return s;
  });
})();

export const section = (id: SectionId) => SECTIONS.find((s) => s.id === id)!;
export const sectionAt = (t: number) => SECTIONS.find((s) => t < s.end) ?? SECTIONS[SECTIONS.length - 1];
