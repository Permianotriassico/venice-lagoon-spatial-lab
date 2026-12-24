import * as amb from './ambience';
import { hashString, makeRng } from './dsp';
import * as ins from './instruments';
import type { AssetSpec } from './spec';

/** 由规格确定性地渲染一段单声道 PCM（同一规格每次结果完全一致） */
export function renderAsset(s: AssetSpec): Float32Array {
  const seed = hashString(s.key);
  const rng = makeRng(seed);
  switch (s.kind) {
    case 'bassPizz':
    case 'rhodes':
    case 'guitar':
    case 'vibes':
      return ins[s.kind](s.sr, s.dur, s.midi, s.vel, rng);
    case 'bassArco':
      return ins.bassArco(s.sr, s.dur, s.midi, s.len, rng);
    case 'lead':
      return ins.leadPhrase(s.sr, s.dur, s.notes, s.part, seed);
    case 'swirl':
    case 'tap':
    case 'ride':
    case 'swell':
    case 'hat':
    case 'kick':
      return ins[s.kind](s.sr, s.dur, rng);
    case 'gull':
    case 'wader':
    case 'wind':
    case 'water':
    case 'slap':
    case 'oar':
    case 'engine':
    case 'passby':
      return amb[s.kind](s.sr, s.dur, rng);
    case 'bell':
      return amb.bell(s.sr, s.dur, s.midi, rng);
    case 'horn':
    case 'foghorn':
      return amb.horn(s.sr, s.dur, rng, s.kind === 'foghorn');
  }
}
