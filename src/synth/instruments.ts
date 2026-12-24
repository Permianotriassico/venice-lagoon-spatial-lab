import {
  Biquad, addPartial, fadeEdges, filterInPlace, makeRng, mtof, normalize, smoothRandom,
} from './dsp';
import type { Rng } from './dsp';
import type { PhraseNote } from './spec';

interface PluckOptions {
  sr: number;
  dur: number;
  freq: number;
  /** 激励噪声亮度 (Hz) */
  bright: number;
  /** 拨弦位置（弦长比例），产生梳状陷波 */
  pos: number;
  /** 基频处 T60 */
  t60: number;
  /** 环路低通 0..1，越大高频衰减越快 */
  damp: number;
}

/** Karplus-Strong 拨弦：分数延迟 + 环路低通，音高准确 */
function pluck(rng: Rng, o: PluckOptions): Float32Array {
  const { sr, freq } = o;
  const out = new Float32Array(Math.ceil(o.dur * sr));
  const period = sr / freq;
  const w = (2 * Math.PI * freq) / sr;
  // 环路低通 y = (1-s)x + s·x[-1]，其相位延迟需从周期中扣除
  const s = o.damp * 0.5;
  const phaseDelay = Math.atan2(s * Math.sin(w), 1 - s + s * Math.cos(w)) / w;
  const loss = 10 ** (-3 / (freq * o.t60)) / Math.hypot(1 - s + s * Math.cos(w), s * Math.sin(w));
  const total = period - phaseDelay;
  const n = Math.floor(total - 0.3);
  const frac = total - n;
  const ap = (1 - frac) / (1 + frac);

  const exc = new Float32Array(Math.ceil(period));
  const lp = new Biquad('lowpass', sr, o.bright, 0.6);
  for (let i = 0; i < exc.length * 2; i++) {
    const v = lp.run(rng() * 2 - 1);
    if (i >= exc.length) exc[i - exc.length] = v;
  }
  const mean = exc.reduce((a, b) => a + b, 0) / exc.length;
  const comb = Math.max(1, Math.round(period * o.pos));

  const line = new Float32Array(n);
  let idx = 0;
  let prev = 0;
  let apX = 0;
  let apY = 0;
  for (let i = 0; i < out.length; i++) {
    let x = 0;
    if (i < exc.length) x += exc[i] - mean;
    if (i >= comb && i - comb < exc.length) x -= exc[i - comb] - mean;
    const d = line[idx];
    const filtered = (1 - s) * d + s * prev;
    prev = d;
    const y = ap * filtered + apX - ap * apY;
    apX = filtered;
    apY = y;
    const v = x + y * Math.min(loss, 0.99995);
    line[idx] = v;
    if (++idx >= n) idx = 0;
    out[i] = v;
  }
  return out;
}

export function bassPizz(sr: number, dur: number, midi: number, vel: number, rng: Rng): Float32Array {
  const f = mtof(midi);
  const out = pluck(rng, {
    sr, dur, freq: f, bright: 260 + 800 * vel, pos: 0.27,
    t60: 5.2 * (40 / f) ** 0.35, damp: 0.8 - 0.12 * vel,
  });
  normalize(out, 0.8);
  // 基频补强：大贝斯的厚度主要来自前两个谐波
  addPartial(out, sr, f, 0.42, 3.6 * (40 / f) ** 0.3, 0, 0);
  addPartial(out, sr, f * 2, 0.2, 2.4 * (40 / f) ** 0.3, 0, 0);
  // 琴体：腔体共鸣与木质中频
  filterInPlace(
    out,
    new Biquad('highpass', sr, 32, 0.7),
    new Biquad('peak', sr, 98, 1.1, 4),
    new Biquad('peak', sr, 210, 1.2, 3),
    new Biquad('peak', sr, 720, 1.4, 1),
    new Biquad('lowpass', sr, 800 + 1500 * vel, 0.6),
  );
  normalize(out, 0.8);
  // 指肉触弦与指板声
  const bp = new Biquad('bandpass', sr, 1300, 0.9);
  for (let i = 0; i < 0.05 * sr; i++) {
    out[i] += bp.run(rng() * 2 - 1) * 0.32 * vel * Math.exp(-i / (0.008 * sr));
  }
  fadeEdges(out, sr, 0.002, 0.4);
  return normalize(out, 0.85);
}

export function bassArco(sr: number, dur: number, midi: number, len: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const f0 = mtof(midi);
  const wander = smoothRandom(rng, sr, 1.7);
  const press = smoothRandom(rng, sr, 0.8);
  const noise = new Biquad('bandpass', sr, 900, 0.7);
  const N = Math.min(26, Math.floor(1800 / f0));
  const amps = Array.from({ length: N }, (_, h) => {
    const f = f0 * (h + 1);
    const body = 1 + 1.4 * Math.exp(-(((f - 110) / 45) ** 2)) + 0.8 * Math.exp(-(((f - 260) / 80) ** 2));
    return (body / (h + 1) ** 0.9) * (0.75 + 0.5 * rng());
  });
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const vib = Math.min(1, Math.max(0, t - 0.8)) * 0.0028 * Math.sin(2 * Math.PI * 4.6 * t);
    phase += (f0 * (1 + vib + (wander() - 0.5) * 0.002)) / sr;
    if (phase >= 1) phase -= 1;
    const env = t < len ? Math.min(1, t / 0.9) ** 1.4 : Math.max(0, 1 - (t - len) / (dur - len)) ** 1.6;
    const p = 0.8 + 0.4 * press();
    let v = 0;
    // 弓压越大越亮
    let bright = 1;
    for (let h = 0; h < N; h++) {
      v += amps[h] * bright * Math.sin(2 * Math.PI * phase * (h + 1));
      bright *= 0.86 + 0.08 * p * env;
    }
    out[i] = env * (v * p + noise.run(rng() * 2 - 1) * 0.35 * (0.6 + 0.4 * Math.sin(2 * Math.PI * phase)));
  }
  fadeEdges(out, sr, 0.05, 0.3);
  return normalize(out, 0.7);
}

export function rhodes(sr: number, dur: number, midi: number, vel: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const f = mtof(midi);
  const decay = 6.5 * (262 / f) ** 0.45;
  // 音叉 + 拾音器非线性：基频为主，力度越大二、三次谐波越强
  const drive = 0.25 + 0.95 * vel * vel;
  addPartial(out, sr, f, 1, decay, 0, rng() * 0.3);
  addPartial(out, sr, f * 1.0009, 0.22, decay * 0.8, 0, 1.2);
  addPartial(out, sr, f * 2, 0.34 * drive, decay * 0.55);
  addPartial(out, sr, f * 3, 0.17 * drive, decay * 0.35);
  addPartial(out, sr, f * 4, 0.07 * drive, decay * 0.25);
  addPartial(out, sr, f * 5, 0.04 * drive, decay * 0.18);
  // 音叉的钟鸣分音
  addPartial(out, sr, f * 7.13, 0.12 * drive, 0.55);
  addPartial(out, sr, f * 11.8, 0.05 * drive, 0.28);
  // 音槌
  const lp = new Biquad('lowpass', sr, 900, 0.8);
  for (let i = 0; i < 0.03 * sr; i++) {
    out[i] += lp.run(rng() * 2 - 1) * 0.35 * vel * Math.exp(-i / (0.005 * sr));
  }
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    out[i] *= 1 - 0.13 * Math.min(1, t / 0.5) * (0.5 - 0.5 * Math.cos(2 * Math.PI * 4.3 * t));
  }
  filterInPlace(
    out,
    new Biquad('highpass', sr, 70, 0.7),
    new Biquad('lowpass', sr, 2600 + 3000 * vel, 0.6),
  );
  fadeEdges(out, sr, 0.003, 0.5);
  return normalize(out, 0.8);
}

export function guitar(sr: number, dur: number, midi: number, vel: number, rng: Rng): Float32Array {
  const f = mtof(midi);
  const out = pluck(rng, {
    sr, dur, freq: f, bright: 1500 + 2800 * vel, pos: 0.17, t60: 4.2 * (220 / f) ** 0.4, damp: 0.42,
  });
  // 空心琴体 + 颈位拾音器滚降
  filterInPlace(
    out,
    new Biquad('highpass', sr, 95, 0.7),
    new Biquad('peak', sr, 195, 1.3, 3),
    new Biquad('peak', sr, 480, 1.0, 2),
    new Biquad('peak', sr, 2300, 0.9, 3.5),
    new Biquad('lowpass', sr, 3000 + 1700 * vel, 0.75),
  );
  normalize(out, 0.8);
  const bp = new Biquad('bandpass', sr, 2600, 1.2);
  for (let i = 0; i < 0.02 * sr; i++) {
    out[i] += bp.run(rng() * 2 - 1) * 0.2 * vel * Math.exp(-i / (0.003 * sr));
  }
  fadeEdges(out, sr, 0.001, 0.3);
  return normalize(out, 0.8);
}

export function vibes(sr: number, dur: number, midi: number, vel: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const f = mtof(midi);
  const t60 = 7 * (440 / f) ** 0.4;
  addPartial(out, sr, f, 1, t60);
  addPartial(out, sr, f * 3.984, 0.26 * (0.4 + vel), t60 * 0.3);
  addPartial(out, sr, f * 9.95, 0.1 * vel, t60 * 0.09);
  addPartial(out, sr, f * 6.4, 0.03 * vel, 0.2);
  const lp = new Biquad('bandpass', sr, 700, 0.8);
  for (let i = 0; i < 0.03 * sr; i++) {
    out[i] += lp.run(rng() * 2 - 1) * 0.3 * vel * Math.exp(-i / (0.004 * sr));
  }
  // 慢速马达颤音
  for (let i = 0; i < out.length; i++) {
    out[i] *= 1 - 0.24 * (0.5 - 0.5 * Math.cos((2 * Math.PI * 3.6 * i) / sr));
  }
  fadeEdges(out, sr, 0.001, 0.6);
  return normalize(out, 0.75);
}

// ------------------------------------------------------------------ 萨克斯

/**
 * 次中音萨克斯：整句加法合成。
 * 谐波包络由基频、音量（吹奏力度越大越亮）与管体共振峰共同决定；
 * 带起音下滑、连音滑动、延迟出现的颤音、逐谐波抖动，以及随簧片周期调制的气声。
 */
export function leadPhrase(
  sr: number,
  dur: number,
  notes: PhraseNote[],
  part: 'tone' | 'breath',
  seed: number,
): Float32Array {
  const rng = makeRng(seed);
  const out = new Float32Array(Math.ceil(dur * sr));
  const BLOCK = 64;
  const H = 30;
  const phases = Float64Array.from({ length: H }, () => rng());
  const shimmer = Array.from({ length: H }, () => smoothRandom(rng, sr / BLOCK, 3 + rng() * 4));
  const drift = smoothRandom(rng, sr / BLOCK, 1.3);
  const amps = new Float64Array(H);
  const next = new Float64Array(H);
  const hiss = [new Biquad('bandpass', sr, 2300, 0.55), new Biquad('bandpass', sr, 5200, 0.7)];

  const last = notes[notes.length - 1];
  const end = last.t + last.d;
  let pitch = notes[0].midi - 0.9;
  let amp = 0;
  let idx = 0;
  let cycle = 0;
  const glide = 1 - Math.exp(-BLOCK / (0.02 * sr));
  const scoop = 1 - Math.exp(-BLOCK / (0.055 * sr));
  const swell = 1 - Math.exp(-BLOCK / (0.028 * sr));

  for (let i0 = 0; i0 < out.length; i0 += BLOCK) {
    const t = i0 / sr;
    while (idx < notes.length - 1 && t >= notes[idx + 1].t) idx++;
    const n = notes[idx];
    const local = t - n.t;
    pitch += (n.midi - pitch) * (idx === 0 && local < 0.25 ? scoop : glide);

    // 颤音：长音约 0.3 秒后渐入
    const depth = n.d > 0.8 ? Math.min(1, Math.max(0, (local - 0.3) / 0.6)) * 0.19 : 0;
    const rate = 4.7 + 0.5 * Math.min(1, local / 2);
    let p = pitch + depth * Math.sin(2 * Math.PI * rate * local) + (drift() - 0.5) * 0.07;

    // 力度：长音先弱后强再收，音与音之间轻微吐音
    let target = n.vel;
    if (n.d > 1.2) target *= 0.8 + 0.3 * Math.sin(Math.PI * Math.min(1, local / n.d));
    if (local < 0.03 && idx > 0) target *= 0.55;
    if (t > end - 0.12) {
      target *= Math.max(0, (end - t) / 0.12);
      p -= 0.35 * Math.min(1, (t - (end - 0.12)) / 0.12);
    }
    if (t >= end) target = 0;
    const amp0 = amp;
    amp += (target - amp) * swell;
    const f0 = mtof(p);

    if (part === 'tone') {
      const fc = 520 + 1500 * amp ** 1.4;
      for (let h = 0; h < H; h++) {
        const f = f0 * (h + 1);
        if (f > 9500) {
          next[h] = 0;
          continue;
        }
        const roll = 1 / (1 + (f / fc) ** 2.4);
        const formant =
          1 +
          0.9 * Math.exp(-(((f - 480) / 170) ** 2)) +
          1.1 * Math.exp(-(((f - 1250) / 260) ** 2)) +
          0.9 * Math.exp(-(((f - 2700) / 500) ** 2));
        // 簧片：奇次略强，二次谐波给出圆锥管的厚度
        const reed = h === 0 ? 0.8 : h === 1 ? 1 : h % 2 === 0 ? 0.85 : 0.68;
        next[h] = roll * formant * reed * (0.82 + 0.36 * shimmer[h]());
      }
      if (i0 === 0) amps.set(next);
      const stop = Math.min(BLOCK, out.length - i0);
      for (let h = 0; h < H; h++) {
        if (amps[h] === 0 && next[h] === 0) continue;
        const inc = (f0 * (h + 1)) / sr;
        let ph = phases[h];
        for (let j = 0; j < stop; j++) {
          const x = j / BLOCK;
          out[i0 + j] +=
            (amps[h] + (next[h] - amps[h]) * x) * (amp0 + (amp - amp0) * x) * Math.sin(2 * Math.PI * ph);
          ph += inc;
        }
        phases[h] = ph - Math.floor(ph);
      }
      amps.set(next);
    } else {
      // 起音瞬间气流更多；弱奏时气声比例更高（subtone）
      const onset = Math.exp(-local / 0.05) * (idx === 0 ? 0.7 : 0.25);
      const flow = (0.22 + 0.2 * amp + onset) * Math.min(1, amp * 3.5);
      const inc = f0 / sr;
      for (let j = 0; j < BLOCK && i0 + j < out.length; j++) {
        cycle += inc;
        const gate = 0.45 + 0.55 * (0.5 + 0.5 * Math.cos(2 * Math.PI * cycle)) ** 2;
        const w = rng() * 2 - 1;
        out[i0 + j] = (hiss[0].run(w) + 0.45 * hiss[1].run(w)) * flow * gate;
      }
    }
  }
  if (part === 'tone') {
    for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i] * 0.34) * 0.75;
  } else {
    for (let i = 0; i < out.length; i++) out[i] *= 0.22;
  }
  fadeEdges(out, sr, 0.004, 0.05);
  return out;
}

// ------------------------------------------------------------------ 鼓刷

export function swirl(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const hp = new Biquad('highpass', sr, 900, 0.7);
  const bp = new Biquad('peak', sr, 2600, 0.8, 5);
  const lp = new Biquad('lowpass', sr, 7200, 0.6);
  const head = new Biquad('bandpass', sr, 330, 1.2);
  const grain = smoothRandom(rng, sr, 85);
  const slow = smoothRandom(rng, sr, 5);
  const skew = 0.85 + rng() * 0.3;
  for (let i = 0; i < out.length; i++) {
    const x = i / out.length;
    // 圆周扫动：速度变化带来两次明暗起伏
    const sweep = Math.sin(Math.PI * x ** skew) * (0.62 + 0.38 * Math.sin(2 * Math.PI * (x * 2 - 0.2)));
    const w = rng() * 2 - 1;
    const bristles = 0.45 + 0.75 * grain() ** 2;
    out[i] = (lp.run(bp.run(hp.run(w))) * bristles + head.run(w) * 0.5) * sweep * (0.8 + 0.4 * slow());
  }
  fadeEdges(out, sr, 0.18, 0.25);
  return normalize(out, 0.5);
}

export function tap(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  addPartial(out, sr, 185 + rng() * 10, 0.5, 0.16);
  addPartial(out, sr, 332 + rng() * 14, 0.32, 0.12);
  addPartial(out, sr, 495 + rng() * 20, 0.16, 0.09);
  const hp = new Biquad('highpass', sr, 1300, 0.7);
  const lp = new Biquad('lowpass', sr, 8000, 0.6);
  // 刷丝不是同时落下：若干微小冲击叠成一簇
  const hits = Array.from({ length: 9 }, () => ({ t: rng() ** 1.5 * 0.018, a: 0.4 + rng() * 0.6 }));
  const wires = 0.05 + rng() * 0.03;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    let env = 0.22 * Math.exp(-t / wires);
    for (const h of hits) if (t >= h.t) env += 0.3 * h.a * Math.exp(-(t - h.t) / 0.006);
    out[i] += lp.run(hp.run(rng() * 2 - 1)) * env;
  }
  fadeEdges(out, sr, 0.0008, 0.05);
  return normalize(out, 0.7);
}

function cymbalModes(out: Float32Array, sr: number, rng: Rng, amp: number, t60: number, lo: number, hi: number) {
  for (let k = 0; k < 64; k++) {
    const f = lo * (hi / lo) ** ((k + rng()) / 64);
    addPartial(out, sr, f, (amp * (0.3 + rng())) / 8, t60 * (0.5 + 0.7 * rng()) * (lo / f) ** 0.28, 0, rng() * 6.28);
  }
}

export function ride(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  // 清晰的 ping 加上暗色金属余响
  addPartial(out, sr, 2760 + rng() * 60, 0.3, 0.5);
  addPartial(out, sr, 4130 + rng() * 90, 0.18, 0.35);
  cymbalModes(out, sr, rng, 0.9, 3.4, 420, 9500);
  const bp = new Biquad('highpass', sr, 3500, 0.7);
  for (let i = 0; i < 0.09 * sr; i++) out[i] += bp.run(rng() * 2 - 1) * 0.35 * Math.exp(-i / (0.014 * sr));
  filterInPlace(out, new Biquad('highpass', sr, 380, 0.7), new Biquad('highshelf', sr, 6000, 0.7, -5));
  fadeEdges(out, sr, 0.001, 0.8);
  return normalize(out, 0.5);
}

/** 刷丝滚奏的镲片渐强，用于段落衔接 */
export function swell(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const peak = dur * 0.5;
  for (let k = 0; k < 40; k++) {
    const t = (k / 40) * peak + rng() * 0.05;
    const grain = new Float32Array(Math.ceil(2.6 * sr));
    for (let m = 0; m < 9; m++) {
      const f = 420 * 20 ** rng();
      addPartial(grain, sr, f, 0.3 + rng(), 2.4 * (420 / f) ** 0.3, 0, rng() * 6.28);
    }
    const g = (t / peak) ** 2.2;
    const at = Math.floor(t * sr);
    const attack = 0.03 * sr;
    for (let i = 0; i < grain.length && at + i < out.length; i++) {
      out[at + i] += grain[i] * g * Math.min(1, i / attack);
    }
  }
  filterInPlace(out, new Biquad('highpass', sr, 400, 0.7), new Biquad('highshelf', sr, 5500, 0.7, -5));
  fadeEdges(out, sr, 0.3, 1.8);
  return normalize(out, 0.45);
}

export function hat(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  const hp = new Biquad('highpass', sr, 4800, 0.8);
  const lp = new Biquad('lowpass', sr, 11000, 0.7);
  for (let i = 0; i < out.length; i++) {
    out[i] = lp.run(hp.run(rng() * 2 - 1)) * Math.exp(-i / (0.022 * sr));
  }
  addPartial(out, sr, 640 + rng() * 40, 0.06, 0.05);
  fadeEdges(out, sr, 0.001, 0.05);
  return normalize(out, 0.45);
}

export function kick(sr: number, dur: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(dur * sr));
  let phase = 0;
  const lp = new Biquad('lowpass', sr, 700, 0.7);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    phase += (54 + 34 * Math.exp(-t / 0.028)) / sr;
    out[i] =
      Math.sin(2 * Math.PI * phase) * Math.exp(-t / 0.14) +
      lp.run(rng() * 2 - 1) * 0.5 * Math.exp(-t / 0.012);
  }
  fadeEdges(out, sr, 0.003, 0.1);
  return normalize(out, 0.8);
}
