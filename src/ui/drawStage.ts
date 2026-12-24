import { directionFromYaw, distance, gainToDb } from '../core/acoustics';
import { GRID_STEP } from '../core/lab';
import type { LabState } from '../core/lab';
import type { SpeakerConfig, Vec3 } from '../core/types';
import { Projection } from './projection';
import { SPEAKER_COLORS, SPEAKER_ICONS } from './theme';

export const NODE_RADIUS = 17;
export const HANDLE_DISTANCE = 40;
const FONT = 'Arial, "Microsoft YaHei UI", sans-serif';
const INK = '#17181c';
const PAPER = '#f1ead9';
const LIGHT = '#faf5e8';
const SOFT = '#67635a';
const icons = typeof Path2D === 'undefined' ? [] : SPEAKER_ICONS.map((d) => new Path2D(d));

export interface Frame {
  state: LabState;
  projection: Projection;
  /** 平滑后的各路电平（线性 RMS） */
  levels: number[];
  audible: boolean[];
  hover: number | null;
  time: number;
  width: number;
  height: number;
  /** 俯视程度 0..1，1 = 纯平面 */
  flat: number;
}

/** 朝向手柄的屏幕位置（固定像素距离，方便拖动） */
export function handlePoint(p: Projection, o: Vec3 & { yaw: number }): [number, number] {
  const d = directionFromYaw(o.yaw);
  const [x0, y0] = p.of(o);
  const [x1, y1] = p.point(o.x + d.x, o.y + d.y, o.z);
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const k = (HANDLE_DISTANCE * Math.max(0.6, len / p.scale)) / len;
  return [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k];
}

export function drawStage(g: CanvasRenderingContext2D, f: Frame) {
  const { projection: p, state } = f;
  const { room, listener, speakers } = state.layout;
  g.clearRect(0, 0, f.width, f.height);

  const line = (a: [number, number], b: [number, number]) => {
    g.beginPath();
    g.moveTo(...a);
    g.lineTo(...b);
    g.stroke();
  };
  const poly = (pts: [number, number][], close = true) => {
    g.beginPath();
    pts.forEach((q, i) => (i ? g.lineTo(...q) : g.moveTo(...q)));
    if (close) g.closePath();
  };
  const L = room.length;
  const W = room.width;
  const H = room.height;

  // 地面与网格
  poly([p.point(0, 0, 0), p.point(L, 0, 0), p.point(L, W, 0), p.point(0, W, 0)]);
  g.fillStyle = LIGHT;
  g.fill();
  g.lineWidth = 1;
  const grid = (step: number, style: string) => {
    g.strokeStyle = style;
    for (let i = 0; i * step <= L + 1e-6; i++) line(p.point(i * step, 0, 0), p.point(i * step, W, 0));
    for (let i = 0; i * step <= W + 1e-6; i++) line(p.point(0, i * step, 0), p.point(L, i * step, 0));
  };
  if (state.gridSnap && p.scale * GRID_STEP > 6) grid(GRID_STEP, '#efe7d4');
  grid(1, '#ddd2ba');

  g.fillStyle = SOFT;
  g.font = `11px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const every = p.scale < 26 ? 5 : p.scale < 42 ? 2 : 1;
  const offset = 13 / p.scale;
  for (let i = 0; i <= L; i += every) g.fillText(String(i), ...p.point(i, W + offset, 0));
  for (let i = 0; i <= W; i += every) g.fillText(String(i), ...p.point(-offset, i, 0));

  // 墙体
  g.strokeStyle = INK;
  g.lineWidth = 3;
  poly([p.point(0, 0, 0), p.point(L, 0, 0), p.point(L, W, 0), p.point(0, W, 0)]);
  g.stroke();
  if (f.flat < 0.98) {
    g.globalAlpha = (1 - f.flat) * 0.8;
    g.strokeStyle = SOFT;
    g.lineWidth = 1;
    poly([p.point(0, 0, H), p.point(L, 0, H), p.point(L, W, H), p.point(0, W, H)]);
    g.stroke();
    for (const [x, y] of [[0, 0], [L, 0], [L, W], [0, W]]) line(p.point(x, y, 0), p.point(x, y, H));
    g.globalAlpha = 1;
  }
  // 黑板
  g.strokeStyle = INK;
  g.lineWidth = 9;
  line(p.point(L * 0.3, 0, 0), p.point(L * 0.7, 0, 0));
  g.fillStyle = INK;
  g.font = `700 12px ${FONT}`;
  g.fillText('黑板 / 前墙', ...p.point(L / 2, -offset, 0));

  // 连线与距离
  const [lx, ly] = p.of(listener);
  g.font = `700 11px ${FONT}`;
  for (const s of speakers) {
    const on = state.selected === s.id || f.hover === s.id;
    const color = SPEAKER_COLORS[s.id - 1];
    const [sx, sy] = p.of(s);
    g.globalAlpha = f.audible[s.id - 1] ? (on ? 1 : 0.55) : 0.2;
    g.strokeStyle = color;
    g.lineWidth = on ? 2.5 : 1;
    g.setLineDash(on ? [] : [3, 4]);
    line([sx, sy], [lx, ly]);
    g.setLineDash([]);
    const text = `${distance(s, listener).toFixed(2)} m`;
    const mx = sx + (lx - sx) * 0.42;
    const my = sy + (ly - sy) * 0.42;
    const w = g.measureText(text).width + 8;
    g.globalAlpha = f.audible[s.id - 1] ? 1 : 0.4;
    g.fillStyle = LIGHT;
    g.fillRect(mx - w / 2, my - 8, w, 16);
    g.fillStyle = on ? color : SOFT;
    g.fillText(text, mx, my);
  }
  g.globalAlpha = 1;

  // 高度立杆
  if (f.flat < 0.98) {
    for (const o of [...speakers, listener]) {
      g.globalAlpha = (1 - f.flat) * 0.7;
      g.strokeStyle = 'id' in o ? SPEAKER_COLORS[(o as SpeakerConfig).id - 1] : INK;
      g.lineWidth = 1;
      line(p.point(o.x, o.y, 0), p.of(o));
      ellipse(g, p, { ...o, z: 0 }, 0.09);
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  const order = [...speakers].sort((a, b) => p.of(a)[1] - p.of(b)[1]);
  for (const s of order) drawCoverage(g, f, s);
  for (const s of order) drawSpeaker(g, f, s);
  drawListener(g, f);
}

function ellipse(g: CanvasRenderingContext2D, p: Projection, c: Vec3, r: number) {
  g.beginPath();
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * 2 * Math.PI;
    const q = p.point(c.x + r * Math.cos(a), c.y + r * Math.sin(a), c.z);
    if (i) g.lineTo(...q);
    else g.moveTo(...q);
  }
}

function sector(g: CanvasRenderingContext2D, p: Projection, s: SpeakerConfig, angle: number, r: number) {
  const n = Math.max(8, Math.ceil(angle / 8));
  g.beginPath();
  if (angle < 359.9) g.moveTo(...p.of(s));
  for (let i = 0; i <= n; i++) {
    const d = directionFromYaw(s.yaw - angle / 2 + (angle * i) / n);
    g.lineTo(...p.point(s.x + d.x * r, s.y + d.y * r, s.z));
  }
  g.closePath();
}

/** 指向性扇区与声压波纹 */
function drawCoverage(g: CanvasRenderingContext2D, f: Frame, s: SpeakerConfig) {
  const { projection: p } = f;
  const i = s.id - 1;
  const color = SPEAKER_COLORS[i];
  const on = f.state.selected === s.id;
  const dim = f.audible[i] ? 1 : 0.25;
  const reach = 1.35;

  g.fillStyle = color;
  g.strokeStyle = color;
  g.lineWidth = 1;
  g.globalAlpha = (on ? 0.16 : 0.08) * dim;
  sector(g, p, s, s.coneOuterAngle, reach);
  g.fill();
  g.globalAlpha = (on ? 0.3 : 0.15) * dim;
  sector(g, p, s, s.coneInnerAngle, reach);
  g.fill();
  g.globalAlpha = (on ? 0.8 : 0.35) * dim;
  g.stroke();

  // 波纹：半径随电平增大，三圈依次向外扩散
  const level = f.levels[i];
  const strength = Math.min(1, Math.max(0, (gainToDb(level) + 52) / 42));
  if (strength > 0.02) {
    for (let k = 0; k < 3; k++) {
      const phase = (f.time * 0.9 + k / 3 + i * 0.13) % 1;
      g.globalAlpha = (1 - phase) * strength * 0.75;
      g.lineWidth = 0.6 + 1.6 * strength * (1 - phase);
      ellipse(g, p, s, 0.22 + phase * (0.25 + 1.0 * strength));
      g.stroke();
    }
  }
  g.globalAlpha = 1;
}

function drawHandle(g: CanvasRenderingContext2D, p: Projection, o: Vec3 & { yaw: number }, color: string, strong: boolean) {
  const [x, y] = p.of(o);
  const [hx, hy] = handlePoint(p, o);
  g.strokeStyle = color;
  g.globalAlpha = strong ? 1 : 0.6;
  g.lineWidth = strong ? 2 : 1.2;
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(hx, hy);
  g.stroke();
  g.beginPath();
  g.arc(hx, hy, strong ? 5.5 : 3, 0, 7);
  g.fillStyle = strong ? color : LIGHT;
  g.fill();
  g.stroke();
  g.globalAlpha = 1;
}

function drawSpeaker(g: CanvasRenderingContext2D, f: Frame, s: SpeakerConfig) {
  const { projection: p, state } = f;
  const i = s.id - 1;
  const color = SPEAKER_COLORS[i];
  const on = state.selected === s.id;
  const [x, y] = p.of(s);
  if (!f.audible[i]) g.globalAlpha = 0.45;
  drawHandle(g, p, s, color, on || f.hover === s.id);
  if (!f.audible[i]) g.globalAlpha = 0.45;

  // 乐器 = 方块，环境音 = 圆
  const r = on ? NODE_RADIUS + 2 : NODE_RADIUS;
  g.beginPath();
  if (s.id <= 5) g.rect(x - r, y - r, r * 2, r * 2);
  else g.arc(x, y, r + 1, 0, 7);
  g.fillStyle = color;
  g.fill();
  if (on) {
    g.strokeStyle = INK;
    g.lineWidth = 3;
    g.stroke();
  }
  g.save();
  g.translate(x - 10.5, y - 10.5);
  g.scale(0.875, 0.875);
  g.strokeStyle = LIGHT;
  g.lineWidth = 1.8;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.stroke(icons[i]);
  g.restore();

  g.fillStyle = INK;
  g.font = `900 13px ${FONT}`;
  g.textAlign = 'center';
  g.fillText(`${s.id}`, x - NODE_RADIUS - 9, y - NODE_RADIUS + 5);
  g.font = `11px ${FONT}`;
  g.fillStyle = on ? INK : SOFT;
  g.fillText(`↕${s.z.toFixed(1)}`, x, y + NODE_RADIUS + 12);
  g.globalAlpha = 1;
}

function drawListener(g: CanvasRenderingContext2D, f: Frame) {
  const { projection: p, state } = f;
  const l = state.layout.listener;
  const on = state.selected === 0;
  const [x, y] = p.of(l);
  drawHandle(g, p, l, INK, on || f.hover === 0);
  const [hx, hy] = handlePoint(p, l);
  const a = Math.atan2(hy - y, hx - x);
  g.save();
  g.translate(x, y);
  g.rotate(a);
  g.fillStyle = INK;
  g.strokeStyle = on ? '#e8622c' : LIGHT;
  g.lineWidth = on ? 3 : 1.5;
  // 鼻尖、双耳、头
  g.beginPath();
  g.moveTo(20, 0);
  g.lineTo(11, -6);
  g.lineTo(11, 6);
  g.closePath();
  g.fill();
  for (const side of [-1, 1]) {
    g.beginPath();
    g.ellipse(-1, side * 14, 5, 3.5, 0, 0, 7);
    g.fill();
  }
  g.beginPath();
  g.arc(0, 0, 13.5, 0, 7);
  g.fill();
  g.stroke();
  g.restore();
  g.fillStyle = PAPER;
  g.font = `700 12px "Microsoft YaHei UI", sans-serif`;
  g.textAlign = 'center';
  g.fillText('听', x, y + 0.5);
}
