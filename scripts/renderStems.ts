/**
 * 离线渲染 8 路干声并统计响度、频谱与音准，用于自检配器。
 * 运行：node scripts/renderStems.ts [--wav]   （--wav 会把 8 路分轨与干混音写入 out/）
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
const { buildScore } = (await server.ssrLoadModule('/src/music/score.ts')) as typeof import('../src/music/score');
const { renderAsset } = (await server.ssrLoadModule('/src/synth/render.ts')) as typeof import('../src/synth/render');
const { SECTIONS } = (await server.ssrLoadModule('/src/music/form.ts')) as typeof import('../src/music/form');

const SR = 44100;
const score = buildScore();
const t0 = Date.now();
const pcm = new Map<string, { d: Float32Array; sr: number }>();
let samples = 0;
const cost: Record<string, number> = {};
for (const a of score.assets) {
  const s = performance.now();
  const d = renderAsset(a);
  cost[a.kind] = (cost[a.kind] ?? 0) + performance.now() - s;
  if (!d.every(Number.isFinite)) throw new Error(`非有限样本：${a.key}`);
  pcm.set(a.key, { d, sr: a.sr });
  samples += d.length;
}
console.log(`素材 ${score.assets.length} 个，${((samples * 4) / 1e6).toFixed(0)} MB，合成 ${Date.now() - t0} ms`);
console.log(Object.entries(cost).map(([k, v]) => `${k} ${v.toFixed(0)}`).join('  '));

const N = score.duration * SR;
const stems = score.tracks.map((t) => {
  const out = new Float32Array(N);
  for (const ev of t.events) {
    const { d, sr } = pcm.get(ev.asset)!;
    const step = (ev.rate * sr) / SR;
    const i0 = Math.round(ev.t * SR);
    const len = Math.floor((ev.dur + ev.release) * SR);
    for (let i = 0; i < len; i++) {
      const p = i * step;
      const k = Math.floor(p);
      if (k + 1 >= d.length) break;
      const env = i < ev.dur * SR ? 1 : 1 - (i - ev.dur * SR) / (ev.release * SR);
      // 越过末尾的余音绕回开头：即无缝循环的稳态
      out[(i0 + i) % N] += (d[k] + (d[k + 1] - d[k]) * (p - k)) * ev.gain * env;
    }
  }
  return out;
});

const db = (x: number) => (20 * Math.log10(x + 1e-9)).toFixed(1).padStart(6);
const rms = (b: Float32Array, a: number, z: number) => {
  let s = 0;
  for (let i = a; i < z; i++) s += b[i] ** 2;
  return Math.sqrt(s / (z - a));
};
const BANDS = [[20, 80], [80, 200], [200, 500], [500, 1200], [1200, 3000], [3000, 7000], [7000, 16000]];
console.log('\n轨道        峰值   RMS  | 各段 RMS: ' + SECTIONS.map((s) => s.id).join(' '));
stems.forEach((b, i) => {
  let p = 0;
  for (const v of b) p = Math.max(p, Math.abs(v));
  console.log(
    score.tracks[i].short.padEnd(9), db(p), db(rms(b, 0, N)), '|',
    SECTIONS.map((s) => db(rms(b, s.start * SR, s.end * SR))).join(' '),
    '| ev', score.tracks[i].events.length,
  );
});
/** 均匀抽取 400 个 8192 点窗做 FFT，累计功率谱 */
const FFT = 8192;
const win = Float64Array.from({ length: FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT));
const cosT = Float64Array.from({ length: FFT / 2 }, (_, k) => Math.cos((-2 * Math.PI * k) / FFT));
const sinT = Float64Array.from({ length: FFT / 2 }, (_, k) => Math.sin((-2 * Math.PI * k) / FFT));
function fft(re: Float64Array, im: Float64Array) {
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const a = re[i]; re[i] = re[j]; re[j] = a; const b = im[i]; im[i] = im[j]; im[j] = b; }
  }
  for (let len = 2; len <= FFT; len <<= 1) {
    const half = len >> 1, stride = FFT / len;
    for (let i = 0; i < FFT; i += len) {
      for (let k = 0; k < half; k++) {
        const c = cosT[k * stride], s = sinT[k * stride], a = i + k, j = a + half;
        const xr = re[j] * c - im[j] * s, xi = re[j] * s + im[j] * c;
        re[j] = re[a] - xr; im[j] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
}
console.log('\n频段能量占比 %: ' + BANDS.map(([a, z]) => `${a}-${z}`).join('  '));
stems.forEach((b, i) => {
  const e = BANDS.map(() => 0);
  const re = new Float64Array(FFT), im = new Float64Array(FFT);
  for (let w = 0; w < 400; w++) {
    const at = Math.floor((w * (N - FFT)) / 400);
    for (let k = 0; k < FFT; k++) { re[k] = b[at + k] * win[k]; im[k] = 0; }
    fft(re, im);
    for (let k = 1; k < FFT / 2; k++) {
      const f = (k * SR) / FFT;
      const j = BANDS.findIndex(([lo, hi]) => f >= lo && f < hi);
      if (j >= 0) e[j] += re[k] ** 2 + im[k] ** 2;
    }
  }
  const sum = e.reduce((a, c) => a + c, 0);
  console.log(score.tracks[i].short.padEnd(9), e.map((x) => ((x / sum) * 100).toFixed(1).padStart(7)).join(' '));
});

if (process.argv.includes('--wav')) {
  mkdirSync('out', { recursive: true });
  const write = (name: string, b: Float32Array) => {
    const buf = Buffer.alloc(44 + b.length * 2);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + b.length * 2, 4); buf.write('WAVEfmt ', 8);
    buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(b.length * 2, 40);
    for (let i = 0; i < b.length; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, b[i])) * 32767), 44 + i * 2);
    writeFileSync(`out/${name}.wav`, buf);
  };
  stems.forEach((b, i) => write(`${i + 1}-${score.tracks[i].short.replace(/\W/g, '_')}`, b));
  const mix = new Float32Array(N);
  for (const b of stems) for (let i = 0; i < N; i++) mix[i] += b[i] * 0.4;
  write('dry-mix', mix);
}
await server.close();
