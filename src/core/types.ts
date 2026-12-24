/**
 * 坐标约定（全系统统一，也是导出 JSON 的约定）
 *  - 原点在教室左前角的地面；单位米
 *  - x：向右（教室长边）；y：向后（远离黑板）；z：向上
 *  - yaw：俯视顺时针为正，0° 朝黑板（-y），90° 朝右墙（+x）
 */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type RoomPresetId = 'classroom' | 'treated' | 'hall';

export interface RoomConfig {
  /** X 方向尺寸（长） */
  length: number;
  /** Y 方向尺寸（宽） */
  width: number;
  /** Z 方向尺寸（高） */
  height: number;
  preset: RoomPresetId;
}

export interface Cone {
  /** 全角（度），与 PannerNode.coneInnerAngle 同义 */
  coneInnerAngle: number;
  coneOuterAngle: number;
  /** 线性增益 0..1 */
  coneOuterGain: number;
}

export interface SpeakerConfig extends Vec3, Cone {
  id: number;
  yaw: number;
  gainDb: number;
}

export interface ListenerConfig extends Vec3 {
  yaw: number;
}

export interface Layout {
  room: RoomConfig;
  listener: ListenerConfig;
  speakers: SpeakerConfig[];
}

export const SPEAKER_COUNT = 8;
export type MonitorMode = 'headphones' | 'speakers';
