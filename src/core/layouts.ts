import { ROOM_LIMITS, clamp, normalizeYaw, yawTowards } from './acoustics';
import { SPEAKER_COUNT } from './types';
import type { Layout, ListenerConfig, RoomConfig, RoomPresetId, SpeakerConfig } from './types';

export const DEFAULT_ROOM: RoomConfig = { length: 10, width: 8, height: 3.5, preset: 'classroom' };
export const DEFAULT_CONE = { coneInnerAngle: 90, coneOuterAngle: 240, coneOuterGain: 0.22 };
const EAR = 1.2;
const MARGIN = 0.1;

export type LayoutPresetId = 'octagon' | 'stage' | 'rings' | 'gallery';

interface Spot {
  id: number;
  /** 相对房间尺寸 0..1 */
  u: number;
  v: number;
  z: number;
  /** 省略时朝向听者 */
  yaw?: number;
  gainDb?: number;
  cone?: Partial<typeof DEFAULT_CONE>;
}

export const LAYOUT_PRESETS: Record<LayoutPresetId, { name: string; hint: string }> = {
  octagon: { name: '八边形等距环绕', hint: 'Octagonal Ring：8 只音箱等角等距围绕听者' },
  stage: { name: '前场舞台 + 环境包围', hint: 'Stage + Surround：乐队在前，环境音在两侧与后方' },
  rings: { name: '内外双圈嵌套', hint: 'Inner Quartet + Outer Lagoon：内圈四重奏，外圈泻湖' },
  gallery: { name: '散点沉浸画廊', hint: 'Gallery Scatter：音箱散布全场，适合走动聆听' },
};

function speaker(room: RoomConfig, listener: ListenerConfig, s: Spot): SpeakerConfig {
  const x = s.u * room.length;
  const y = s.v * room.width;
  return {
    id: s.id,
    x: round(x),
    y: round(y),
    z: round(Math.min(s.z, room.height - MARGIN)),
    yaw: Math.round(s.yaw ?? yawTowards({ x, y }, listener)),
    gainDb: s.gainDb ?? 0,
    ...DEFAULT_CONE,
    ...s.cone,
  };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

export function buildPreset(id: LayoutPresetId, room: RoomConfig): Layout {
  const center = { x: round(room.length / 2), y: round(room.width / 2), z: EAR, yaw: 0 };
  let listener: ListenerConfig = center;
  let spots: Spot[];

  if (id === 'octagon') {
    // 从正前方顺时针：萨克斯在前，节奏组分列两侧，环境音在后半圈
    const order = [4, 5, 3, 7, 8, 6, 1, 2];
    const r = Math.min(room.length, room.width) / 2 - 0.7;
    spots = order.map((sid, i) => {
      const a = (i / 8) * 2 * Math.PI;
      return {
        id: sid,
        u: (center.x + r * Math.sin(a)) / room.length,
        v: (center.y - r * Math.cos(a)) / room.width,
        z: EAR,
      };
    });
  } else if (id === 'stage') {
    listener = { ...center, y: round(room.width * 0.62) };
    spots = [
      { id: 1, u: 0.36, v: 0.13, z: 0.9 },
      { id: 2, u: 0.2, v: 0.2, z: 1.1 },
      { id: 3, u: 0.64, v: 0.12, z: 1.1, gainDb: -1 },
      { id: 4, u: 0.5, v: 0.24, z: 1.4 },
      { id: 5, u: 0.8, v: 0.2, z: 1.1 },
      { id: 6, u: 0.5, v: 0.94, z: 2.8 },
      { id: 7, u: 0.06, v: 0.68, z: 0.6 },
      { id: 8, u: 0.94, v: 0.8, z: 0.8 },
    ];
  } else if (id === 'rings') {
    spots = [
      { id: 1, u: 0.34, v: 0.64, z: 0.8, gainDb: -2 },
      { id: 2, u: 0.34, v: 0.34, z: 1.1, gainDb: -2 },
      { id: 4, u: 0.5, v: 0.26, z: 1.4, gainDb: -2 },
      { id: 5, u: 0.66, v: 0.34, z: 1.1, gainDb: -2 },
      { id: 3, u: 0.66, v: 0.64, z: 1.1, gainDb: -3 },
      { id: 6, u: 0.5, v: 0.06, z: 3.0, gainDb: 1 },
      { id: 7, u: 0.05, v: 0.9, z: 0.5, gainDb: 1 },
      { id: 8, u: 0.95, v: 0.9, z: 0.8, gainDb: 1 },
    ];
  } else {
    listener = { ...center, x: round(room.length * 0.45), y: round(room.width * 0.55) };
    spots = [
      { id: 1, u: 0.08, v: 0.12, z: 0.6, yaw: 135 },
      { id: 2, u: 0.3, v: 0.4, z: 1.0, yaw: 60 },
      { id: 3, u: 0.88, v: 0.42, z: 1.2, yaw: 270 },
      { id: 4, u: 0.62, v: 0.18, z: 1.6, yaw: 200 },
      { id: 5, u: 0.66, v: 0.78, z: 1.3, yaw: 330 },
      { id: 6, u: 0.14, v: 0.86, z: 3.1, yaw: 45 },
      { id: 7, u: 0.4, v: 0.93, z: 0.3, yaw: 0 },
      { id: 8, u: 0.95, v: 0.94, z: 0.7, yaw: 315 },
    ];
  }

  const speakers = spots.map((s) => speaker(room, listener, s)).sort((a, b) => a.id - b.id);
  return sanitizeLayout({ room: { ...room }, listener, speakers });
}

/** 把所有物体约束在房间内、数值约束在合法范围 */
export function sanitizeLayout(l: Layout): Layout {
  const room: RoomConfig = {
    length: clamp(l.room.length, ...ROOM_LIMITS.length),
    width: clamp(l.room.width, ...ROOM_LIMITS.width),
    height: clamp(l.room.height, ...ROOM_LIMITS.height),
    preset: l.room.preset,
  };
  const inside = <T extends { x: number; y: number; z: number; yaw: number }>(o: T): T => ({
    ...o,
    x: clamp(o.x, MARGIN, room.length - MARGIN),
    y: clamp(o.y, MARGIN, room.width - MARGIN),
    z: clamp(o.z, MARGIN, room.height - MARGIN),
    yaw: normalizeYaw(o.yaw),
  });
  return {
    room,
    listener: inside(l.listener),
    speakers: l.speakers.map((s) => {
      const coneInnerAngle = clamp(s.coneInnerAngle, 10, 360);
      return {
        ...inside(s),
        coneInnerAngle,
        coneOuterAngle: clamp(s.coneOuterAngle, coneInnerAngle, 360),
        coneOuterGain: clamp(s.coneOuterGain, 0, 1),
        gainDb: clamp(s.gainDb, -40, 12),
      };
    }),
  };
}

export const cloneLayout = (l: Layout): Layout => structuredClone(l);

const FORMAT = 'venice-lagoon-spatial-lab/layout';

export function exportLayout(l: Layout, names: readonly string[]): string {
  return JSON.stringify(
    {
      format: FORMAT,
      version: 1,
      units: { distance: 'm', angle: 'deg', gain: 'dB' },
      convention:
        '原点=教室左前角地面；x 向右，y 向后（远离黑板），z 向上；yaw 俯视顺时针，0=朝黑板，90=朝右墙',
      room: l.room,
      listener: l.listener,
      speakers: l.speakers.map((s) => ({
        id: s.id,
        name: names[s.id - 1],
        x: s.x,
        y: s.y,
        z: s.z,
        yaw: s.yaw,
        gain: s.gainDb,
        coneInnerAngle: s.coneInnerAngle,
        coneOuterAngle: s.coneOuterAngle,
        coneOuterGain: s.coneOuterGain,
      })),
    },
    null,
    2,
  );
}

/** 解析并校验；不合法时抛出可直接显示给用户的错误 */
export function importLayout(text: string): Layout {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('文件不是有效的 JSON');
  }
  const obj = record(raw, '根对象');
  const r = record(obj.room, 'room');
  const preset = r.preset ?? 'classroom';
  if (preset !== 'classroom' && preset !== 'treated' && preset !== 'hall') {
    throw new Error(`room.preset 无法识别：${String(preset)}`);
  }
  const li = record(obj.listener, 'listener');
  if (!Array.isArray(obj.speakers) || obj.speakers.length !== SPEAKER_COUNT) {
    throw new Error(`speakers 必须恰好包含 ${SPEAKER_COUNT} 只音箱`);
  }
  const speakers = obj.speakers.map((v: unknown, i): SpeakerConfig => {
    const at = `speakers[${i}]`;
    const s = record(v, at);
    return {
      id: num(s.id, `${at}.id`),
      x: num(s.x, `${at}.x`),
      y: num(s.y, `${at}.y`),
      z: num(s.z, `${at}.z`),
      yaw: num(s.yaw, `${at}.yaw`),
      gainDb: num(s.gain, `${at}.gain`),
      coneInnerAngle: num(s.coneInnerAngle ?? DEFAULT_CONE.coneInnerAngle, `${at}.coneInnerAngle`),
      coneOuterAngle: num(s.coneOuterAngle ?? DEFAULT_CONE.coneOuterAngle, `${at}.coneOuterAngle`),
      coneOuterGain: num(s.coneOuterGain ?? DEFAULT_CONE.coneOuterGain, `${at}.coneOuterGain`),
    };
  });
  speakers.sort((a, b) => a.id - b.id);
  if (speakers.some((s, i) => s.id !== i + 1)) throw new Error('音箱 id 必须是 1–8 且不重复');
  return sanitizeLayout({
    room: {
      length: num(r.length, 'room.length'),
      width: num(r.width, 'room.width'),
      height: num(r.height, 'room.height'),
      preset: preset as RoomPresetId,
    },
    listener: {
      x: num(li.x, 'listener.x'),
      y: num(li.y, 'listener.y'),
      z: num(li.z, 'listener.z'),
      yaw: num(li.yaw, 'listener.yaw'),
    },
    speakers,
  });
}

function record(v: unknown, at: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`缺少或无效：${at}`);
  return v as Record<string, unknown>;
}

function num(v: unknown, at: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${at} 必须是数字`);
  return v;
}
