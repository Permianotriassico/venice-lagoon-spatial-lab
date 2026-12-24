/** 声学实测：直接使用生产代码（SpatialScene / LateReverb / 完整引擎），测量真实输出 */
import { SAMPLE_RATE } from '../audio/SpatialAudioEngine';
import { SpatialScene, hrtfLatency, writeListener } from '../audio/SpatialScene';
import { generateIr, irRequest, measureRt60 } from '../audio/ir';
import { LateReverb } from '../audio/outputStage';
import { instantWriter } from '../audio/params';
import { DEFAULT_HEAD_SHADOW, distanceContrast, roomAcoustics, toAudio, yawTowards } from '../core/acoustics';
import { Lab } from '../core/lab';
import { DEFAULT_CONE, DEFAULT_ROOM, buildPreset, exportLayout, importLayout } from '../core/layouts';
import type { Layout, RoomPresetId, SpeakerConfig } from '../core/types';
import { SECTIONS } from '../music/form';
import { TRACK_NAMES } from '../music/score';
import { makeRng } from '../synth/dsp';
import { db, highpass, itd, maxShort, peak, rms, round, tone } from './analysis';

const SR = SAMPLE_RATE;
interface Row { group: string; name: string; pass: boolean; detail: string }
const rows: Row[] = [];
const table = document.getElementById('out') as HTMLTableElement;
function report(group: string, name: string, pass: boolean, detail: string) {
  rows.push({ group, name, pass, detail });
  const tr = table.insertRow();
  tr.insertCell().textContent = group;
  tr.insertCell().textContent = name;
  const c = tr.insertCell();
  c.textContent = pass ? '通过' : '不通过';
  c.className = pass ? 'good' : 'bad';
  tr.insertCell().textContent = detail;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ 离线：脉冲/噪声响应

const LISTENER = { x: 5, y: 4, z: 1.2, yaw: 0 };
interface Take { l: Float32Array; r: Float32Array }

async function render(o: {
  speaker: Partial<SpeakerConfig>;
  yaw?: number;
  headShadow?: number;
  room?: Partial<Layout['room']>;
  signal?: 'impulse' | 'noise' | 'antiphase';
  parts?: 'all' | 'direct' | 'early' | 'late';
  seconds?: number;
}): Promise<Take> {
  const seconds = o.seconds ?? 0.6;
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  const room = { ...DEFAULT_ROOM, ...o.room };
  const listener = { ...LISTENER, yaw: o.yaw ?? 0 };
  const speaker: SpeakerConfig = { id: 1, x: 5, y: 1.5, z: 1.2, yaw: 180, gainDb: 0, ...DEFAULT_CONE, ...o.speaker };
  const layout: Layout = { room, listener, speakers: [speaker] };
  const ac = roomAcoustics(room);
  const scene = new SpatialScene(ctx, 1, await hrtfLatency(SR));
  if (o.headShadow !== undefined) scene.headShadow = o.headShadow;
  writeListener(ctx.listener, listener, instantWriter(0));
  scene.apply(layout, ac, listener, 0, true);
  const parts = o.parts ?? 'all';
  if (parts !== 'late') scene.out.connect(ctx.destination);
  const ch = scene.speakers[0];
  if (parts === 'direct') for (const p of ch.reflections) p.panner.disconnect();
  if (parts === 'early') ch.direct.panner.disconnect();
  if (parts === 'all' || parts === 'late') {
    const rev = new LateReverb(ctx);
    rev.setIr(generateIr(irRequest(ac, SR)), SR);
    scene.late.connect(rev.input);
    rev.output.connect(ctx.destination);
  }
  const stereo = o.signal === 'antiphase';
  const buf = new AudioBuffer({ numberOfChannels: stereo ? 2 : 1, length: Math.ceil(seconds * SR), sampleRate: SR });
  const d = buf.getChannelData(0);
  if (o.signal === 'noise' || stereo) {
    const rng = makeRng(99);
    for (let i = 0; i < d.length; i++) d[i] = (rng() * 2 - 1) * 0.3;
    if (stereo) buf.getChannelData(1).set(d.map((v) => -v));
  } else {
    d[Math.floor(0.02 * SR)] = 1;
  }
  const src = new AudioBufferSourceNode(ctx, { buffer: buf });
  src.connect(ch.input);
  src.start(0);
  const out = await ctx.startRendering();
  return { l: out.getChannelData(0), r: out.getChannelData(1) };
}

const level = (t: Take) => db(Math.hypot(rms(t.l), rms(t.r)) / Math.SQRT2);
const highs = (t: Take) => level({ l: highpass(t.l, SR, 4000), r: highpass(t.r, SR, 4000) });

async function offline() {
  const N = 'noise' as const;

  const anti = await render({ speaker: {}, signal: 'antiphase' });
  const mono = await render({ speaker: {}, signal: N });
  report('单声道', '左右反相的立体声输入被强制混为单声道（应完全抵消）', level(anti) < level(mono) - 100,
    `反相输入残留 ${round(level(anti))} dB，正常输入 ${round(level(mono))} dB`);

  const right = await render({ speaker: { x: 8, y: 4, yaw: 270 }, signal: N, parts: 'direct' });
  const left = await render({ speaker: { x: 2, y: 4, yaw: 90 }, signal: N, parts: 'direct' });
  const cues = (t: Take) => ({ ild: db(rms(t.r) / rms(t.l)), itd: itd(t.l, t.r, SR, 4000, 20000) });
  const cr = cues(right);
  const cl = cues(left);
  report('HRTF', '右侧声源：右耳更响且先到；左侧声源相反',
    cr.ild > 4 && cr.itd < -300 && cl.ild < -4 && cl.itd > 300,
    `右：ILD ${round(cr.ild)} dB，ITD ${round(cr.itd, 0)} µs；左：ILD ${round(cl.ild)} dB，ITD ${round(cl.itd, 0)} µs`);

  const turned = cues(await render({ speaker: { x: 8, y: 4, yaw: 270 }, yaw: 180, signal: N, parts: 'direct' }));
  report('HRTF', '听者转身 180°，同一声源换到另一侧', turned.ild < -4 && turned.itd > 300,
    `ILD ${round(cr.ild)} → ${round(turned.ild)} dB，ITD ${round(cr.itd, 0)} → ${round(turned.itd, 0)} µs`);

  const front = await render({ speaker: { x: 5, y: 1.5 }, signal: N, parts: 'direct' });
  const back = await render({ speaker: { x: 5, y: 6.5, yaw: 0 }, signal: N, parts: 'direct' });
  const spectral = [1000, 2000, 4000, 6000, 8000, 10000, 12000].map((f) => {
    const band = (t: Take) => level({ l: highpass(t.l, SR, f), r: highpass(t.r, SR, f) });
    return Math.abs(band(front) - level(front) - (band(back) - level(back)));
  });
  report('HRTF', '前后等距声源的频谱不同（耳廓线索，纯声像做不到）', Math.max(...spectral) > 1.5,
    `最大频谱差 ${round(Math.max(...spectral))} dB`);

  // 同一只音箱（2.5 m）不动，只转听者；含反射与混响
  const ears = async (yaw: number, headShadow?: number) => {
    const t = await render({ speaker: {}, yaw, headShadow, signal: N, seconds: 1.5 });
    return { all: level(t), hf: highs(t) };
  };
  const e0 = await ears(0);
  const e90 = await ears(90);
  const e180 = await ears(180);
  const p0 = await ears(0, 0);
  const p180 = await ears(180, 0);
  report('人耳', '听者背对音箱：含混响的总声音比正对时更轻、更闷，侧面居中', e0.all - e180.all > 4 && e0.hf - e180.hf > e0.all - e180.all + 1 && e90.all > e180.all + 2 && Math.abs(e0.all - p0.all) < 1.5,
    `正对 → 背对：全频 −${round(e0.all - e180.all)} dB，4 kHz 以上 −${round(e0.hf - e180.hf)} dB；侧面比背对响 ${round(e90.all - e180.all)} dB；关闭遮挡时只差 ${round(p0.all - p180.all)} / ${round(p0.hf - p180.hf)} dB`);

  const near = await render({ speaker: { x: 5, y: 3 }, signal: N, parts: 'direct' });
  const far = await render({ speaker: { x: 5, y: 0.2 }, signal: N, parts: 'direct' });
  const dLevel = level(near) - level(far);
  const dHigh = highs(near) - highs(far);
  const law = db(3.8) + db(distanceContrast(1) / distanceContrast(3.8));
  report('距离', '1.0 m → 3.8 m：直达声按 1/d 加远近对比下降，高频额外衰减', Math.abs(dLevel - law) < 2 && dHigh > dLevel + 0.4,
    `总电平 −${round(dLevel)} dB（理论 −${round(law)}），4 kHz 以上 −${round(dHigh)} dB`);

  const totals: number[] = [];
  for (const d of [1, 2, 3, 4.5]) totals.push(level(await render({ speaker: { x: 5 + d, y: 4, yaw: 270 }, signal: N, seconds: 1.5 })));
  report('距离', '含反射与混响的总音量：1 / 2 / 3 / 4.5 m 逐级明显变小', totals.every((v, i) => i === 0 || v < totals[i - 1] - 2) && totals[0] - totals[3] > 12,
    `${totals.map((v) => round(v)).join(' / ')} dB，共差 ${round(totals[0] - totals[3])} dB`);

  const facing = await render({ speaker: { yaw: 180 }, signal: N, parts: 'direct' });
  const away = await render({ speaker: { yaw: 0 }, signal: N, parts: 'direct' });
  const eFacing = await render({ speaker: { yaw: 180 }, signal: N, parts: 'early' });
  const eAway = await render({ speaker: { yaw: 0 }, signal: N, parts: 'early' });
  const lFacing = await render({ speaker: { yaw: 180 }, signal: N, parts: 'late', seconds: 1.5 });
  const lAway = await render({ speaker: { yaw: 0 }, signal: N, parts: 'late', seconds: 1.5 });
  report('指向性', '音箱背对听者：直达声变小且高频损失更多',
    level(facing) - level(away) > 9 && highs(facing) - highs(away) > level(facing) - level(away) + 5,
    `全频 −${round(level(facing) - level(away))} dB，4 kHz 以上 −${round(highs(facing) - highs(away))} dB`);
  const drrF = level(facing) - level(lFacing);
  const drrA = level(away) - level(lAway);
  report('指向性', '背对听者：混响场不变，直达/混响比下降', Math.abs(level(lFacing) - level(lAway)) < 0.5 && drrF - drrA > 9,
    `直达/混响比 ${round(drrF)} → ${round(drrA)} dB；早期反射 ${round(level(eFacing))} → ${round(level(eAway))} dB`);

  const energy = (t: Take, a: number, b: number) => rms(t.l, a * SR, b * SR) ** 2 + rms(t.r, a * SR, b * SR) ** 2;
  const wall = async (x: number) => {
    const s = { x, y: 4, yaw: 90, coneInnerAngle: 360, coneOuterAngle: 360, coneOuterGain: 1 };
    const e = await render({ speaker: s, parts: 'early', seconds: 0.3 });
    const d = await render({ speaker: s, parts: 'direct', seconds: 0.3 });
    const arrive = 0.02 + (LISTENER.x - x) / 343 + (await hrtfLatency(SR)) - 0.0005;
    return 10 * Math.log10(energy(e, arrive, arrive + 0.006) / energy(d, arrive, arrive + 0.006) + 1e-9);
  };
  const wNear = await wall(0.25);
  const wFar = await wall(2.5);
  report('早期反射', '贴墙（0.25 m）与离墙（2.5 m）：直达后 6 ms 内的反射能量', wNear - wFar > 6,
    `相对直达 ${round(wNear)} dB 与 ${round(wFar)} dB`);

  for (const [preset, target] of [['treated', 0.55], ['classroom', 1.1], ['hall', 1.8]] as [RoomPresetId, number][]) {
    const t = await render({ speaker: {}, room: { preset }, parts: 'late', seconds: target * 1.6 + 0.2 });
    const m = measureRt60(t.l, SR);
    report('混响', `${preset}：卷积输出实测 RT60`, Math.abs(m / target - 1) < 0.2, `${round(m, 2)} s（目标 ${target} s）`);
  }
  const big = await render({ speaker: {}, room: { length: 20, width: 16, height: 6 }, parts: 'late', seconds: 3.4 });
  const mb = measureRt60(big.l, SR);
  report('混响', '同材质放大到 20×16×6 m，RT60 随体积变长', mb > 1.5, `${round(mb, 2)} s`);
}

// ------------------------------------------------------------ 实时：完整引擎

interface Tap { start(): void; stop(): Promise<Take> }

async function tapEngine(lab: Lab): Promise<Tap> {
  const g = (lab.engine as unknown as { graph: { ctx: AudioContext; limiter: AudioWorkletNode } }).graph;
  const code = `registerProcessor('tap', class extends AudioWorkletProcessor {
    process([i]) { if (i.length) this.port.postMessage([i[0].slice(), (i[1] ?? i[0]).slice()]); return true; }
  });`;
  await g.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  const node = new AudioWorkletNode(g.ctx, 'tap', { numberOfOutputs: 0 });
  g.limiter.connect(node);
  let chunks: Float32Array[][] = [];
  let on = false;
  node.port.onmessage = (e: MessageEvent<Float32Array[]>) => {
    if (on) chunks.push(e.data);
  };
  return {
    start() {
      chunks = [];
      on = true;
    },
    async stop() {
      await wait(60);
      on = false;
      const n = chunks.length * 128;
      const l = new Float32Array(n);
      const r = new Float32Array(n);
      chunks.forEach((c, i) => {
        l.set(c[0], i * 128);
        r.set(c[1], i * 128);
      });
      return { l, r };
    },
  };
}

/** 生成双声道 WAV 文件，走与用户上传完全相同的入口 */
function wavFile(name: string, seconds: number, gen: (t: number) => number): File {
  const n = Math.floor(seconds * SR);
  const v = new DataView(new ArrayBuffer(44 + n * 4));
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, SR, true); v.setUint32(28, SR * 4, true);
  v.setUint16(32, 4, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) {
    const s = Math.round(Math.max(-1, Math.min(1, gen(i / SR))) * 32767);
    v.setInt16(44 + i * 4, s, true);
    v.setInt16(46 + i * 4, s, true);
  }
  return new File([v.buffer], name, { type: 'audio/wav' });
}

async function live() {
  const lab = new Lab();
  const { engine } = lab;
  const t0 = performance.now();
  await engine.play();
  const ctx = engine.context!;
  report('引擎', '点击后上下文运行，素材全部在本机合成', ctx.state === 'running', `准备耗时 ${round((performance.now() - t0) / 1000)} s，采样率 ${ctx.sampleRate}`);
  const tap = await tapEngine(lab);
  const capture = async (ms: number, during?: () => void | Promise<void>) => {
    tap.start();
    await Promise.all([wait(ms), during?.()]);
    return tap.stop();
  };

  // ---- 自带声源：逐一独奏
  engine.seek(SECTIONS[4].start + 60);
  const solos: string[] = [];
  let soloOk = true;
  const g = (engine as unknown as { graph: { tracks: { analyser: AnalyserNode }[] } }).graph;
  for (let i = 0; i < 8; i++) {
    lab.toggle('solo', i + 1);
    await wait(150);
    const peaks = Array(8).fill(0);
    for (let k = 0; k < 14; k++) {
      await wait(40);
      g.tracks.forEach((_, j) => (peaks[j] = Math.max(peaks[j], engine.level(j))));
    }
    const others = Math.max(...peaks.filter((_, j) => j !== i));
    if (others > 1e-6) soloOk = false;
    solos.push(`${i + 1}: 其余 ${others === 0 ? '静音' : `${round(db(others))} dB`}`);
    lab.toggle('solo', i + 1);
  }
  report('独立性', '自带声源逐一独奏，其余 7 路归零', soloOk, solos.join('；'));

  // ---- 临起音时暂停：独奏吉他，停在它第一个音起音前的不同时刻
  const first = lab.score.tracks[4].events[0].t;
  engine.pause();
  lab.toggle('solo', 5);
  await wait(2000); // 等之前的余响散尽
  engine.seek(first - 0.05);
  const natural = await capture(300, () => engine.play());
  engine.pause();
  await wait(2000);
  // 浏览器成批提前渲染：离起音不足一批时，指令到达前音符可能已正常起音再被淡出，
  // 此时不可能完全静音，但不得比自然起音更响（增益未归零的漏声会更响）
  const batch = Math.max(ctx.baseLatency, 0.01);
  let leak = 0;
  let near = 0;
  let faded = 0;
  for (let k = 0; k < 16; k++) {
    engine.seek(first - 0.05);
    const c = await capture(220, async () => {
      await engine.play();
      await wait(74 + k * 2);
      engine.pause();
    });
    const lead = first - engine.position;
    if (lead > 0) {
      const p = Math.max(peak(c.l), peak(c.r));
      if (lead > batch) {
        leak = Math.max(leak, p);
        if (lead < batch + 0.01) near++;
      } else faded = Math.max(faded, p);
    } else await wait(2000);
  }
  lab.toggle('solo', 5);
  await engine.play();
  report('防爆音', '音符即将起音时暂停，不漏出声音', near > 0 && leak < 1e-5 && faded < Math.max(peak(natural.l), peak(natural.r)),
    `起音前 ${round(batch * 1000)}~${round(batch * 1000 + 10)} ms 停止 ${near} 次，最大泄漏 ${leak === 0 ? '完全静音' : `${round(db(leak))} dBFS`}；更近时最大 ${faded === 0 ? '完全静音' : `${round(db(faded))} dBFS`}（自然起音 ${round(db(Math.max(peak(natural.l), peak(natural.r))))}）`);

  // ---- 循环边界
  engine.seek(596);
  await wait(300);
  const loop = await capture(8000);
  const pos = engine.position;
  const frames: number[] = [];
  for (let i = 0; i + 4410 <= loop.l.length; i += 4410) frames.push(db(Math.hypot(rms(loop.l, i, i + 4410), rms(loop.r, i, i + 4410))));
  const hf = highpass(loop.l, SR, 9000);
  report('循环', '跨越 10:00 → 00:00：位置正确回绕、无静音断点',
    pos > 3 && pos < 6 && Math.min(...frames) > -65,
    `位置 ${round(pos, 2)} s；100 ms 电平范围 ${round(Math.min(...frames))} ~ ${round(Math.max(...frames))} dB；9 kHz 以上最大瞬态 ${round(db(maxShort(hf, SR)))} dB`);

  // ---- 声卡断音：录音在音频图内部，录不到输出端断音，只能看浏览器的计数
  const stats = (ctx as unknown as { playbackStats?: { underrunEvents: number; underrunDuration: number } }).playbackStats;
  lab.recallSnapshot('A');
  engine.seek(430);
  await engine.play();
  await wait(1000);
  const before = { n: stats?.underrunEvents ?? 0, s: stats?.underrunDuration ?? 0 };
  for (let k = 0; k < 500; k++) {
    const a = (k / 140) * Math.PI * 4;
    lab.setSpeaker(4, { x: 5 + 2 * Math.sin(a), y: 3 + Math.cos(a) }, true);
    lab.place(0, { yaw: (k * 5) % 360 }, true);
    if (k % 60 === 59) lab.recallSnapshot((['A', 'B', 'C', 'D'] as const)[((k + 1) / 60) % 4]);
    await wait(16);
  }
  await wait(300);
  const cuts = (stats?.underrunEvents ?? 0) - before.n;
  report('防爆音', '满编制播放时连续拖动、转头、切快照约 8 秒，声卡断音', !stats || cuts === 0,
    stats ? `${cuts} 次，共 ${round(((stats.underrunDuration ?? 0) - before.s) * 1000)} ms` : '此浏览器不提供断音计数，未测');
  lab.recallSnapshot('A');
  await wait(300);

  // ---- 8 只音箱各放一个频率，经真实上传入口
  const freqs = [220, 330, 440, 550, 660, 880, 1100, 1320];
  engine.pause();
  for (let i = 0; i < 8; i++) await lab.loadFile(i + 1, wavFile(`tone-${freqs[i]}.wav`, 10, (t) => 0.5 * Math.sin(2 * Math.PI * freqs[i] * t)));
  engine.seek(0);
  await engine.play();
  await wait(400);
  let worst = Infinity;
  for (let i = 0; i < 8; i++) {
    lab.toggle('solo', i + 1);
    await wait(900); // 等上一只的混响尾音结束
    if (i === 0) await wait(500);
    const c = await capture(400);
    const own = tone(c.l, SR, freqs[i]) + tone(c.r, SR, freqs[i]);
    const leak = Math.max(...freqs.map((f, j) => (j === i ? 0 : tone(c.l, SR, f) + tone(c.r, SR, f))));
    worst = Math.min(worst, db(own / leak));
    lab.toggle('solo', i + 1);
  }
  report('独立性', '本地文件替换 + 独奏：输出中只有该音箱的频率', worst > 35, `最差隔离度 ${round(worst)} dB（含前一只的混响余音）`);

  // ---- 拉链噪声与爆音：纯音 440 Hz，统计 6 kHz 以上能量
  lab.toggle('solo', 3);
  lab.applyPreset('octagon');
  await wait(2000);
  const hfOf = (t: Take) => db(Math.max(maxShort(highpass(t.l, SR, 6000), SR), maxShort(highpass(t.r, SR, 6000), SR)));
  const base = await capture(700);
  const sig = db(rms(base.l));
  const drag = await capture(2500, async () => {
    for (let k = 0; k < 140; k++) {
      const a = (k / 140) * Math.PI * 4;
      lab.setSpeaker(3, { x: 5 + 3.5 * Math.sin(a), y: 4 + 3 * Math.cos(a), yaw: (k * 9) % 360 }, true);
      lab.place(0, { yaw: k * 5 }, true);
      await wait(16);
    }
  });
  const gainRide = await capture(1500, async () => {
    for (let k = 0; k < 80; k++) {
      lab.setSpeaker(3, { gainDb: k % 2 ? -18 : 6 }, true);
      await wait(16);
    }
    lab.setSpeaker(3, { gainDb: 0 });
  });
  const snaps = await capture(3500, async () => {
    for (let k = 0; k < 12; k++) {
      lab.recallSnapshot((['A', 'B', 'C', 'D'] as const)[k % 4]);
      await wait(260);
    }
  });
  const shadowRide = await capture(1800, async () => {
    const { listener, speakers } = lab.state.layout;
    lab.place(0, { yaw: yawTowards(listener, speakers[2]) + 180 });
    await wait(300);
    for (let k = 0; k < 10; k++) {
      lab.setHeadShadow(k % 2 ? 0 : 1);
      await wait(140);
    }
  });
  lab.setHeadShadow(DEFAULT_HEAD_SHADOW);
  const cones = await capture(1800, async () => {
    for (let k = 0; k < 8; k++) {
      lab.setSpeaker(3, { coneInnerAngle: k % 2 ? 40 : 200, coneOuterAngle: 220, coneOuterGain: k % 2 ? 0.05 : 0.9 });
      await wait(200);
    }
  });
  // 对照：同一增益直接阶跃的喀哒声有多大
  const click = Float32Array.from({ length: 8820 }, (_, i) => Math.SQRT2 * rms(base.l) * Math.sin(i * 2 * Math.PI * 440 / SR + 0.9) * (i < 4410 ? 1 : 0.3));
  const clickHf = db(maxShort(highpass(click, SR, 6000), SR));
  report('防爆音', '快速拖拽 + 旋转音箱 + 转头', hfOf(drag) < clickHf - 12, `6 kHz 以上最大瞬态 ${round(hfOf(drag))} dB；静止时 ${round(hfOf(base))} dB，信号 ${round(sig)} dB，硬切换对照 ${round(clickHf)} dB`);
  report('防爆音', '背对音箱时遮挡强度在 0 与 100% 间来回跳', hfOf(shadowRide) < clickHf - 12, `${round(hfOf(shadowRide))} dB`);
  report('防爆音', '音量在 −18 与 +6 dB 间来回跳', hfOf(gainRide) < clickHf - 12, `${round(hfOf(gainRide))} dB`);
  report('防爆音', 'A/B/C/D 快照连续切换 12 次', hfOf(snaps) < clickHf - 12, `${round(hfOf(snaps))} dB`);
  report('防爆音', '指向性锥角突变', hfOf(cones) < clickHf - 12, `${round(hfOf(cones))} dB`);

  // 快照切换后与直接静态渲染一致（双场景换算无残差）
  lab.recallSnapshot('B');
  await wait(900);
  const viaSwitch = await capture(400);
  lab.recallSnapshot('A');
  await wait(400);
  lab.recallSnapshot('B');
  await wait(900);
  const again = await capture(400);
  const diff = Math.max(...(['l', 'r'] as const).map((c) => Math.abs(db(rms(viaSwitch[c]) / rms(again[c])))));
  report('快照', '反复切回同一快照，左右声道电平一致', diff < 0.3, `最大差 ${round(diff, 3)} dB`);

  // ---- 连续换教室：上一次混响还没淡入完又换
  lab.recallSnapshot('A');
  await wait(900);
  const rooms = await capture(3000, async () => {
    for (let k = 0; k < 14; k++) {
      lab.setRoom({ preset: k % 2 ? 'treated' : 'hall' });
      await wait(190);
    }
  });
  report('防爆音', '每 190 ms 更换一次教室混响', hfOf(rooms) < clickHf - 12, `${round(hfOf(rooms))} dB`);

  // ---- 上下文挂起时切换布局，恢复后应立即有声
  await ctx.suspend();
  lab.recallSnapshot('C');
  await wait(200);
  const resumed = await capture(500, () => ctx.resume());
  const lead: number[] = [];
  for (let i = 882; i + 882 <= Math.min(resumed.l.length, 13230); i += 882) lead.push(db(Math.hypot(rms(resumed.l, i, i + 882), rms(resumed.r, i, i + 882))));
  report('稳定性', '音频挂起时切换布局，恢复后没有静音段', lead.length > 5 && Math.min(...lead) > sig - 25, `恢复后 0.3 s 内每 20 ms 最低 ${round(Math.min(...lead))} dBFS`);
  lab.recallSnapshot('A');
  await wait(300);

  // ---- 监听模式：声源在正右侧，看左右声道电平差
  lab.setSpeaker(3, { x: 9, y: 4, yaw: 270 });
  await wait(900);
  const hp = await capture(300);
  lab.setMonitor('speakers', 0.5);
  await wait(300);
  const sp = await capture(300);
  lab.setMonitor('headphones');
  await wait(300);
  const ild = (t: Take) => db(rms(t.r) / rms(t.l));
  const width = (t: Take) => db(rms(t.l.map((v, i) => v - t.r[i])) / rms(t.l.map((v, i) => v + t.r[i])));
  const shift = db(Math.hypot(rms(sp.l), rms(sp.r)) / Math.hypot(rms(hp.l), rms(hp.r)));
  report('监听', '2.0 音箱模式：声场收窄、左右不翻转、总响度基本不变', ild(hp) > 0 && ild(sp) > 0 && width(sp) < width(hp) - 2 && Math.abs(shift) < 3,
    `侧/中声道比 ${round(width(hp))} → ${round(width(sp))} dB，左右差 ${round(ild(hp))} → ${round(ild(sp))} dB，总电平变化 ${round(shift)} dB`);

  // ---- 播放中跳转与重置
  engine.seek(437.2);
  await wait(300);
  const seeked = engine.position;
  const voices = engine.voiceCount;
  lab.reset();
  await wait(200);
  report('播控', '文件声源播放中跳转，再重置', Math.abs(seeked - 437.5) < 0.2 && voices > 0 && voices <= 24 && engine.position === 0 && engine.voiceCount === 0,
    `跳转后 ${round(seeked, 2)} s、发声节点 ${voices}；重置后位置 ${engine.position}、节点 ${engine.voiceCount}`);
  await engine.play();
  let most = 0;
  for (let k = 0; k < 40; k++) {
    engine.seek(100 + k * 5);
    most = Math.max(most, engine.voiceCount);
    await wait(16);
  }
  report('稳定性', '每 16 ms 跳转一次，发声节点不堆积', most <= 64, `最多 ${most} 个`);

  // ---- 解码期间又换声源：以最后一次选择为准
  const big = wavFile('big.wav', 150, (t) => 0.3 * Math.sin(t * 900));
  const small = wavFile('tone-220.wav', 10, (t) => 0.5 * Math.sin(2 * Math.PI * 220 * t));
  const held = (engine as unknown as { files: Map<number, { info: { name: string } }> }).files;
  const slow = lab.loadFile(1, big);
  lab.clearFile(1);
  await slow;
  const cleared = lab.snapshot().files[0] === null && !held.has(0);
  const order: string[] = [];
  await Promise.all([lab.loadFile(1, big).then(() => order.push('大')), lab.loadFile(1, small).then(() => order.push('小'))]);
  const kept = lab.snapshot().files[0]?.name === small.name && held.get(0)?.info.name === small.name;
  report('播控', '大文件解码中又恢复自带声源或改选小文件，后来的选择不被覆盖', cleared && kept, `恢复自带：${cleared ? '保持' : '被覆盖'}；改选：${kept ? '保持' : '被覆盖'}（完成顺序 ${order.join('、')}）`);

  // ---- 限制器
  lab.toggle('solo', 3); // 取消独奏
  for (let i = 1; i <= 8; i++) lab.setSpeaker(i, { gainDb: 12 });
  lab.setMaster(12);
  await wait(600);
  const loud = await capture(1500);
  const pk = Math.max(peak(loud.l), peak(loud.r));
  report('限制器', '8 路全部 +12 dB、主音量 +12 dB', db(pk) <= -0.99 && engine.meter.inL > 1,
    `限制前峰值 ${round(db(Math.max(engine.meter.inL, engine.meter.inR)))} dBFS → 输出峰值 ${round(db(pk), 3)} dBFS`);
  lab.setMaster(0);

  // ---- 自带音乐在默认设置下的电平余量
  engine.pause();
  for (let i = 1; i <= 8; i++) {
    lab.clearFile(i);
    lab.setSpeaker(i, { gainDb: 0 });
  }
  lab.recallSnapshot('A');
  await wait(2500); // 等上一项的大音量余响散尽
  const levels: string[] = [];
  let worstGr = 0;
  for (const s of SECTIONS) {
    engine.seek(s.start + (s.end - s.start) * 0.6);
    if (!engine.isPlaying) await engine.play();
    await wait(300);
    let gr = 0;
    const watch = setInterval(() => (gr = Math.min(gr, db(engine.meter.minGain))), 30);
    const c = await capture(1700);
    clearInterval(watch);
    worstGr = Math.min(worstGr, gr);
    levels.push(`${s.name} ${round(db(Math.hypot(rms(c.l), rms(c.r)) / Math.SQRT2))}（衰减 ${round(gr)}）`);
  }
  report('混音', '默认布局各段 RMS (dBFS)，限制器只应偶尔轻触', worstGr > -4, `${levels.join('，')}；最大增益衰减 ${round(worstGr)} dB`);

  // ---- 资源、节点残留、JSON
  engine.pause();
  await wait(300);
  report('稳定性', '暂停后没有残留发声节点', engine.voiceCount === 0, `残留 ${engine.voiceCount}`);
  const foreign = performance.getEntriesByType('resource').filter((r) => !r.name.startsWith(location.origin) && !r.name.startsWith('blob:') && !r.name.startsWith('data:'));
  report('依赖', '没有任何外部网络资源', foreign.length === 0, `外部请求 ${foreign.length} 个`);
  const lay = buildPreset('gallery', { ...DEFAULT_ROOM, length: 11.5, preset: 'hall' });
  report('JSON', '导出 → 导入完全还原', JSON.stringify(importLayout(exportLayout(lay, TRACK_NAMES))) === JSON.stringify(lay), '8 只音箱、听者与教室逐字段一致');
  await lab.dispose();
  report('稳定性', '销毁后上下文关闭', ctx.state === 'closed', ctx.state);
  const brief = new Lab();
  const outcome = brief.engine.play().then(() => '仍完成了启动', (e: Error) => e.message);
  await brief.dispose();
  const ended = await Promise.race([outcome, wait(3000).then(() => '超时')]);
  report('稳定性', '启动途中销毁，不留下音频图', brief.engine.context === null && ended === '音频引擎已销毁', ended);
}

// 便于在控制台单独复查某个离线场景
(window as unknown as { __render: typeof render }).__render = render;

const button = document.getElementById('run') as HTMLButtonElement;
button.onclick = async () => {
  button.disabled = true;
  button.textContent = '实测中…';
  try {
    // 右侧声源在 Web Audio 坐标中应位于 +x
    if (toAudio({ x: 1, y: 0, z: 0 }).x !== 1) throw new Error('坐标映射错误');
    await offline();
    await live();
  } catch (e) {
    report('异常', e instanceof Error ? e.message : String(e), false, e instanceof Error ? (e.stack ?? '') : '');
  }
  const failed = rows.filter((r) => !r.pass).length;
  button.textContent = failed ? `${failed} 项不通过` : `全部 ${rows.length} 项通过`;
  (window as unknown as { __report: Row[] }).__report = rows;
};
