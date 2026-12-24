import type { RoomConfig, Vec3 } from '../core/types';

/**
 * 平面图与 2.5D 共用同一套正交投影：el = 90° 即正俯视。
 * 屏幕 x = 旋转后的 x；屏幕 y = 旋转后的 y·sin(el) − z·cos(el)
 */
export interface Camera {
  az: number;
  el: number;
}

export class Projection {
  private readonly ca: number;
  private readonly sa: number;
  private readonly se: number;
  private readonly ce: number;
  readonly scale: number;
  private readonly ox: number;
  private readonly oy: number;

  constructor(
    private readonly room: RoomConfig,
    cam: Camera,
    width: number,
    height: number,
    pad: number,
  ) {
    const a = (cam.az * Math.PI) / 180;
    const e = (cam.el * Math.PI) / 180;
    this.ca = Math.cos(a);
    this.sa = Math.sin(a);
    this.se = Math.sin(e);
    this.ce = Math.cos(e);
    // 以房间外接框适配视口
    const w = Math.abs(room.length * this.ca) + Math.abs(room.width * this.sa);
    const h =
      (Math.abs(room.length * this.sa) + Math.abs(room.width * this.ca)) * this.se + room.height * this.ce;
    this.scale = Math.max(4, Math.min((width - pad * 2) / w, (height - pad * 2) / h));
    this.ox = width / 2;
    this.oy = height / 2 + (room.height * this.ce * this.scale) / 2;
  }

  point(x: number, y: number, z: number): [number, number] {
    const u = x - this.room.length / 2;
    const v = y - this.room.width / 2;
    const ru = u * this.ca - v * this.sa;
    const rv = u * this.sa + v * this.ca;
    return [this.ox + ru * this.scale, this.oy + (rv * this.se - z * this.ce) * this.scale];
  }

  of(p: Vec3) {
    return this.point(p.x, p.y, p.z);
  }

  /** 屏幕点反投影到高度为 z 的水平面 */
  unproject(sx: number, sy: number, z: number): { x: number; y: number } {
    const ru = (sx - this.ox) / this.scale;
    const rv = ((sy - this.oy) / this.scale + z * this.ce) / this.se;
    return {
      x: ru * this.ca + rv * this.sa + this.room.length / 2,
      y: -ru * this.sa + rv * this.ca + this.room.width / 2,
    };
  }

  /** 屏幕竖直位移对应的高度变化（米） */
  heightDelta(dy: number): number {
    return this.ce < 0.05 ? 0 : -dy / (this.scale * this.ce);
  }
}
