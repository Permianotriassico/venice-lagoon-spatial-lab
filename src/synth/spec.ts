/** 素材规格：可结构化克隆，发给 Worker 渲染为单声道 PCM */
export interface PhraseNote {
  /** 相对乐句起点（秒） */
  t: number;
  d: number;
  midi: number;
  vel: number;
}

type Body =
  | { kind: 'bassPizz' | 'rhodes' | 'guitar' | 'vibes'; midi: number; vel: number }
  | { kind: 'bassArco'; midi: number; len: number }
  | { kind: 'lead'; part: 'tone' | 'breath'; notes: PhraseNote[] }
  | { kind: 'bell'; midi: number }
  | {
      kind:
        | 'swirl' | 'tap' | 'ride' | 'swell' | 'hat' | 'kick'
        | 'gull' | 'wader' | 'wind'
        | 'water' | 'slap' | 'oar'
        | 'engine' | 'passby' | 'horn' | 'foghorn';
      variant: number;
    };

export type AssetSpec = { key: string; sr: number; dur: number } & Body;
export type AssetKind = AssetSpec['kind'];
