/**
 * 纯函数声学模型：坐标 → 声学参数。不依赖 Web Audio，便于单元测试。
 */
import type { Cone, ListenerConfig, RoomConfig, RoomPresetId, SpeakerConfig, Vec3 } from './types';

export const SPEED_OF_SOUND = 343;
export const REF_DISTANCE = 0.5;
export const BANDS = [125, 250, 500, 1000, 2000, 4000, 8000] as const;

export interface RoomPreset {
  id: RoomPresetId;
  name: string;
  /** 参考教室 10×8×3.5 m 下的中频 RT60（秒） */
  targetRt60: number;
  /** 各倍频程 RT60 相对中频的比例 */
  bandShape: readonly number[];
  /** 单次墙面反射的高频转折 (Hz) */
  wallCutoff: number;
}

export const ROOM_PRESETS: Record<RoomPresetId, RoomPreset> = {
  classroom: {
    id: 'classroom',
    name: '普通石膏/玻璃教室',
    targetRt60: 1.1,
    bandShape: [1.12, 1.08, 1.0, 1.0, 0.92, 0.78, 0.55],
    wallCutoff: 9000,
  },
  treated: {
    id: 'treated',
    name: '吸声处理排练室',
    targetRt60: 0.55,
    bandShape: [1.3, 1.15, 1.02, 0.98, 0.9, 0.8, 0.65],
    wallCutoff: 4200,
  },
  hall: {
    id: 'hall',
    name: '高混响展厅/大教室',
    targetRt60: 1.8,
    bandShape: [1.15, 1.1, 1.02, 0.98, 0.88, 0.68, 0.42],
    wallCutoff: 10500,
  },
};

export const REFERENCE_ROOM = { length: 10, width: 8, height: 3.5 };

export const ROOM_LIMITS = {
  length: [4, 30],
  width: [4, 25],
  height: [2.4, 10],
} as const;

type Dims = Pick<RoomConfig, 'length' | 'width' | 'height'>;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const dbToGain = (db: number) => 10 ** (db / 20);
export const gainToDb = (g: number) => 20 * Math.log10(Math.max(g, 1e-9));
export const normalizeYaw = (deg: number) => ((deg % 360) + 360) % 360;
/** 两个朝向之间的最短有向差 (-180, 180] */
export const yawDelta = (from: number, to: number) => {
  const d = normalizeYaw(to - from);
  return d > 180 ? d - 360 : d;
};

export const volumeOf = (r: Dims) => r.length * r.width * r.height;
export const surfaceOf = (r: Dims) =>
  2 * (r.length * r.width + r.length * r.height + r.width * r.height);

/** Eyring 公式反解：给定目标 RT60 求平均吸声系数 */
export function absorptionForRt60(r: Dims, rt60: number): number {
  return 1 - Math.exp((-0.161 * volumeOf(r)) / (surfaceOf(r) * rt60));
}

export function rt60FromAbsorption(r: Dims, alpha: number): number {
  return (0.161 * volumeOf(r)) / (-surfaceOf(r) * Math.log(1 - alpha));
}

export interface RoomAcoustics {
  volume: number;
  surface: number;
  /** 中频平均吸声系数 */
  alpha: number;
  rt60: number;
  rt60Bands: number[];
  /** 单次反射的压力反射系数 */
  reflectionGain: number;
  wallCutoff: number;
  /** 全指向声源的临界距离（米） */
  criticalDistance: number;
  /** 混合时间：早期反射与后期混响的交界（秒） */
  mixingTime: number;
}

/** 材质（吸声系数）由预设在参考教室标定；尺寸变化时 RT60 随体积/面积重新计算 */
export function roomAcoustics(room: RoomConfig): RoomAcoustics {
  const preset = ROOM_PRESETS[room.preset];
  const alpha = absorptionForRt60(REFERENCE_ROOM, preset.targetRt60);
  const rt60 = rt60FromAbsorption(room, alpha);
  const rt60Bands = preset.bandShape.map((k) =>
    rt60FromAbsorption(room, absorptionForRt60(REFERENCE_ROOM, preset.targetRt60 * k)),
  );
  const volume = volumeOf(room);
  return {
    volume,
    surface: surfaceOf(room),
    alpha,
    rt60,
    rt60Bands,
    reflectionGain: Math.sqrt(1 - alpha),
    wallCutoff: preset.wallCutoff,
    criticalDistance: 0.057 * Math.sqrt(volume / rt60),
    mixingTime: clamp(Math.sqrt(volume) / 1000, 0.01, 0.05),
  };
}

export const directionFromYaw = (yaw: number): Vec3 => {
  const r = (yaw * Math.PI) / 180;
  return { x: Math.sin(r), y: -Math.cos(r), z: 0 };
};

/** 从 from 指向 to 的朝向角 */
export const yawTowards = (from: { x: number; y: number }, to: { x: number; y: number }) =>
  normalizeYaw((Math.atan2(to.x - from.x, -(to.y - from.y)) * 180) / Math.PI);

/** 教室坐标 → Web Audio 右手坐标（x 右，y 上，-z 前） */
export const toAudio = (v: Vec3): Vec3 => ({ x: v.x, y: v.z, z: v.y });

export const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** 音箱轴线与“音箱→听者”连线的夹角（度，0..180） */
export function offAxisAngle(src: Vec3, dir: Vec3, listener: Vec3): number {
  const d = distance(src, listener);
  if (d < 1e-6) return 0;
  const dot =
    (dir.x * (listener.x - src.x) + dir.y * (listener.y - src.y) + dir.z * (listener.z - src.z)) / d;
  return (Math.acos(clamp(dot, -1, 1)) * 180) / Math.PI;
}

/** 与 Web Audio 规范一致的锥形增益 */
export function coneGain(angle: number, c: Cone): number {
  const inner = c.coneInnerAngle / 2;
  const outer = c.coneOuterAngle / 2;
  if (inner >= 180 && outer >= 180) return 1;
  if (angle <= inner) return 1;
  if (angle >= outer) return c.coneOuterGain;
  const x = (angle - inner) / (outer - inner);
  return 1 - x + c.coneOuterGain * x;
}

/** inverse 距离模型：1/d，近距离在 REF_DISTANCE 处封顶（与 PannerNode + 补偿增益一致） */
export const distanceGain = (d: number) => 1 / Math.max(d, REF_DISTANCE);

/** 远近对比的强度：0 为纯物理；0.8 表示距离每加倍，在物理衰减之外再降 4.8 dB */
export const DISTANCE_CONTRAST = 0.8;
/** 对比增益为 0 dB 的距离，取默认布局的典型听音距离，使整体响度基本不变 */
export const CONTRAST_PIVOT = 4;

/**
 * 近大远小的增强增益，作用于音箱的直达、反射与混响全体。
 * 真实房间里混响响度与距离无关，超过临界距离（约 1 m）后总音量几乎不再变化，耳机上很难听出远近；
 * 整体施加不改变直达/混响比。1 m 以内不再继续加大。
 */
export const distanceContrast = (d: number) => (CONTRAST_PIVOT / Math.max(d, 1)) ** DISTANCE_CONTRAST;

/**
 * 离轴高频搁架衰减 (dB)。真实音箱低频近似全指向、高频成束，
 * PannerNode 的锥形只有全频增益，因此高频部分单独建模。
 */
export function offAxisShelfDb(angle: number, c: Cone): number {
  const strength = 1 - c.coneOuterGain;
  const start = (c.coneInnerAngle / 2) * 0.6;
  const end = Math.max(150, start + 1);
  const t = clamp((angle - start) / (end - start), 0, 1);
  return -22 * strength * t * t * (3 - 2 * t);
}

/** 空气吸收低通截止频率。比真实空气略夸张，使教室尺度内的远近音色差异可辨 */
export const airCutoff = (d: number) => clamp(20000 / (1 + 0.2 * Math.max(0, d - 1)), 2500, 20000);

/** 把反射路径上的离轴、空气、墙面三种高频损失合并为一个低通截止频率 */
export function reflectionCutoff(d: number, shelfDb: number, wallCutoff: number, order: number) {
  const offAxis = 16000 * 10 ** (shelfDb / 26);
  const inv = 1 / airCutoff(d) ** 2 + order / wallCutoff ** 2 + 1 / offAxis ** 2;
  return clamp(1 / Math.sqrt(inv), 600, 18000);
}

export type Surface = 'left' | 'right' | 'front' | 'back' | 'floor' | 'ceiling';

export interface ImageSource {
  /** 依次经过的反射面 */
  path: Surface[];
  pos: Vec3;
  dir: Vec3;
}

function mirror(p: Vec3, d: Vec3, s: Surface, r: Dims): { pos: Vec3; dir: Vec3 } {
  const pos = { ...p };
  const dir = { ...d };
  switch (s) {
    case 'left':
      pos.x = -p.x;
      dir.x = -d.x;
      break;
    case 'right':
      pos.x = 2 * r.length - p.x;
      dir.x = -d.x;
      break;
    case 'front':
      pos.y = -p.y;
      dir.y = -d.y;
      break;
    case 'back':
      pos.y = 2 * r.width - p.y;
      dir.y = -d.y;
      break;
    case 'floor':
      pos.z = -p.z;
      dir.z = -d.z;
      break;
    case 'ceiling':
      pos.z = 2 * r.height - p.z;
      dir.z = -d.z;
      break;
  }
  return { pos, dir };
}

export const FIRST_ORDER: Surface[][] = [
  ['left'],
  ['right'],
  ['front'],
  ['back'],
  ['floor'],
  ['ceiling'],
];
/** 四个竖直墙角的二阶反射：音箱贴墙角时的包围感主要来自这里 */
export const CORNERS: Surface[][] = [
  ['left', 'front'],
  ['right', 'front'],
  ['left', 'back'],
  ['right', 'back'],
];
export const REFLECTION_PATHS: Surface[][] = [...FIRST_ORDER, ...CORNERS];

/** 镜像声源法：位置与朝向同时镜像，因此朝墙的音箱会得到更强的墙面反射 */
export function imageSources(src: Vec3, yaw: number, room: Dims): ImageSource[] {
  const dir0 = directionFromYaw(yaw);
  return REFLECTION_PATHS.map((path) => {
    let pos: Vec3 = { x: src.x, y: src.y, z: src.z };
    let dir = dir0;
    for (const s of path) ({ pos, dir } = mirror(pos, dir, s, room));
    return { path, pos, dir };
  });
}

/** 指向性因数 Q（辐射功率相对全指向的倒数），决定送入混响场的能量 */
export function directivityQ(c: Cone): number {
  const N = 180;
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const th = ((i + 0.5) / N) * 180;
    sum += coneGain(th, c) ** 2 * Math.sin((th * Math.PI) / 180) * (Math.PI / N);
  }
  return 2 / sum;
}

/** 混响场送量：与朝向无关、与指向性宽窄有关，所以转开音箱会改变直达/混响比 */
export const lateSendGain = (c: Cone) => Math.sqrt(1 / directivityQ(c));

/** 背面遮挡开满时，正后方的整体衰减与 1.8 kHz 以上的额外衰减 (dB) */
export const HEAD_SHADOW_DB = -9;
export const HEAD_SHADOW_SHELF_DB = -18;
/** 默认强度：正后方约 −6 dB，高频再降约 13 dB */
export const DEFAULT_HEAD_SHADOW = 0.7;

/**
 * 耳廓与头部对后方来声的遮挡程度，0（正面 60° 内）到 1（正后方）。
 * HRTF 自带前后差异，但通用数据的差别较小，这里在其上加强；正面不变，因此默认混音的前方声源不受影响。
 * @param from 声音到达听者的方向：直达声为音箱位置，反射声为镜像位置
 */
export function rearShade(from: Vec3, l: ListenerConfig): number {
  const angle = offAxisAngle(l, directionFromYaw(l.yaw), from);
  const t = clamp((angle - 60) / 120, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 背后音箱激发的混响：整体衰减与直达声相同，高频衰减减半。
 * 真实混响来自四面八方，与朝向无关；但教室里混响比直达声响，不一起处理的话，
 * 2.5 m 处转身只差约 1 dB，听不出来。与 distanceContrast 同样是为听感而做的增强。
 */
export const lateHeadShelfDb = (shade: number) => 0.5 * HEAD_SHADOW_SHELF_DB * shade;

export interface PathParams {
  distance: number;
  delay: number;
  angle: number;
  /** 距离 × 锥形 × 墙面，仅供显示与测试（实际由 PannerNode 计算） */
  gain: number;
  shelfDb: number;
  cutoff: number;
  /** 听者背面遮挡：强度 × 方向系数，0..1 */
  shade: number;
  /** 背面遮挡的全频增益，已计入 gain */
  headGain: number;
}

/** @param headShadow 背面遮挡强度 0..1 */
export function directPath(s: SpeakerConfig, l: ListenerConfig, headShadow = 0): PathParams {
  const d = distance(s, l);
  const angle = offAxisAngle(s, directionFromYaw(s.yaw), l);
  const shade = headShadow * rearShade(s, l);
  const headGain = dbToGain(HEAD_SHADOW_DB * shade);
  return {
    distance: d,
    delay: d / SPEED_OF_SOUND,
    angle,
    gain: distanceGain(d) * coneGain(angle, s) * headGain,
    shelfDb: offAxisShelfDb(angle, s) + HEAD_SHADOW_SHELF_DB * shade,
    cutoff: airCutoff(d),
    shade,
    headGain,
  };
}

export function reflectionPath(
  img: ImageSource,
  s: SpeakerConfig,
  l: ListenerConfig,
  ac: RoomAcoustics,
  headShadow = 0,
): PathParams {
  const d = distance(img.pos, l);
  const angle = offAxisAngle(img.pos, img.dir, l);
  const shade = headShadow * rearShade(img.pos, l);
  const headGain = dbToGain(HEAD_SHADOW_DB * shade);
  const shelfDb = offAxisShelfDb(angle, s) + HEAD_SHADOW_SHELF_DB * shade;
  const order = img.path.length;
  return {
    distance: d,
    delay: d / SPEED_OF_SOUND,
    angle,
    gain: distanceGain(d) * coneGain(angle, s) * ac.reflectionGain ** order * headGain,
    shelfDb,
    cutoff: reflectionCutoff(d, shelfDb, ac.wallCutoff, order),
    shade,
    headGain,
  };
}
