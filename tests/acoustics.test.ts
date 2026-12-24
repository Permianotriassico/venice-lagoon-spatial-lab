import { describe, expect, it } from 'vitest';
import {
  REFLECTION_PATHS, ROOM_PRESETS, airCutoff, coneGain, directPath, directionFromYaw, directivityQ, distanceContrast, distanceGain,
  imageSources, lateSendGain, offAxisAngle, offAxisShelfDb, rearShade, reflectionPath, roomAcoustics, toAudio, yawDelta, yawTowards,
} from '../src/core/acoustics';
import { DEFAULT_CONE, DEFAULT_ROOM } from '../src/core/layouts';
import { generateIr, irRequest, measureRt60 } from '../src/audio/ir';
import { Biquad, filterInPlace } from '../src/synth/dsp';
import type { SpeakerConfig } from '../src/core/types';

const OMNI = { coneInnerAngle: 360, coneOuterAngle: 360, coneOuterGain: 1 };
const speaker = (p: Partial<SpeakerConfig>): SpeakerConfig => ({
  id: 1, x: 5, y: 1, z: 1.2, yaw: 180, gainDb: 0, ...DEFAULT_CONE, ...p,
});
const listener = { x: 5, y: 4, z: 1.2, yaw: 0 };

describe('坐标与朝向', () => {
  it('yaw 0° 朝黑板 (-y)，90° 朝右墙 (+x)', () => {
    expect(directionFromYaw(0).y).toBeCloseTo(-1);
    expect(directionFromYaw(90).x).toBeCloseTo(1);
    expect(yawTowards({ x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(90);
    expect(yawTowards({ x: 5, y: 1 }, listener)).toBeCloseTo(180);
    expect(yawDelta(350, 10)).toBe(20);
  });
  it('映射到 Web Audio 右手坐标：前方为 -z，右为 +x，上为 +y', () => {
    expect(toAudio({ x: 1, y: 2, z: 3 })).toEqual({ x: 1, y: 3, z: 2 });
    const forward = toAudio(directionFromYaw(0));
    expect(forward.z).toBeCloseTo(-1);
  });
});

describe('直达声', () => {
  it('距离加倍衰减 6 dB，近距离封顶', () => {
    expect(distanceGain(4) / distanceGain(2)).toBeCloseTo(0.5);
    expect(distanceGain(0.01)).toBe(distanceGain(0.5));
  });
  it('远近对比：4 m 处不变，越近越响、越远越轻，1 m 内封顶', () => {
    expect(distanceContrast(4)).toBeCloseTo(1);
    expect(distanceContrast(0.3)).toBe(distanceContrast(1));
    expect(20 * Math.log10(distanceContrast(2) / distanceContrast(4))).toBeCloseTo(4.8, 1);
    expect(distanceContrast(8)).toBeLessThan(distanceContrast(5));
  });
  it('延时等于距离除以声速', () => {
    expect(directPath(speaker({}), listener).delay).toBeCloseTo(3 / 343, 6);
  });
  it('锥形增益：轴上 1、背向为 coneOuterGain、中间单调', () => {
    expect(coneGain(0, DEFAULT_CONE)).toBe(1);
    expect(coneGain(180, DEFAULT_CONE)).toBe(DEFAULT_CONE.coneOuterGain);
    let prev = 1;
    for (let a = 0; a <= 180; a += 5) {
      const g = coneGain(a, DEFAULT_CONE);
      expect(g).toBeLessThanOrEqual(prev);
      prev = g;
    }
  });
  it('听者背面遮挡：正面不变，转向背对时单调变轻变闷，强度 0 时关闭', () => {
    const at = (yaw: number, amount: number) => directPath(speaker({}), { ...listener, yaw }, amount);
    const front = at(0, 1);
    expect(front.headGain).toBe(1);
    expect(front.shelfDb).toBeCloseTo(at(0, 0).shelfDb);
    let prev = front;
    for (let yaw = 10; yaw <= 180; yaw += 10) {
      const p = at(yaw, 1);
      expect(p.gain).toBeLessThanOrEqual(prev.gain);
      expect(p.shelfDb).toBeLessThanOrEqual(prev.shelfDb);
      expect(at(-yaw, 1).gain).toBeCloseTo(p.gain);
      prev = p;
    }
    expect(20 * Math.log10(prev.gain / front.gain)).toBeCloseTo(-9);
    expect(at(180, 0).gain).toBeCloseTo(at(0, 0).gain);
  });
  it('背后音箱经前墙的反射来自正面，不受遮挡', () => {
    const l = { ...listener, yaw: 0 };
    const s = speaker({ y: 7 });
    const img = imageSources(s, s.yaw, DEFAULT_ROOM);
    expect(rearShade(s, l)).toBeCloseTo(1);
    expect(rearShade(img[2].pos, l)).toBe(0);
  });
  it('音箱背对听者：离轴 180°，电平与高频都明显下降', () => {
    const front = directPath(speaker({ yaw: 180 }), listener);
    const back = directPath(speaker({ yaw: 0 }), listener);
    expect(front.angle).toBeCloseTo(0);
    expect(back.angle).toBeCloseTo(180);
    expect(back.gain / front.gain).toBeCloseTo(DEFAULT_CONE.coneOuterGain);
    expect(front.shelfDb).toBeCloseTo(0);
    expect(back.shelfDb).toBeLessThan(-12);
  });
  it('全向音箱旋转不改变音色', () => {
    expect(offAxisShelfDb(180, OMNI)).toBeCloseTo(0);
    expect(coneGain(180, OMNI)).toBe(1);
  });
  it('空气吸收随距离单调变暗', () => {
    expect(airCutoff(1)).toBeGreaterThan(airCutoff(5));
    expect(airCutoff(5)).toBeGreaterThan(airCutoff(10));
  });
});

describe('镜像声源', () => {
  const imgs = imageSources({ x: 2, y: 3, z: 1 }, 270, DEFAULT_ROOM);
  const get = (...path: string[]) => imgs.find((i) => i.path.join() === path.join())!;

  it('六个面的镜像坐标正确', () => {
    expect(get('left').pos).toEqual({ x: -2, y: 3, z: 1 });
    expect(get('right').pos).toEqual({ x: 18, y: 3, z: 1 });
    expect(get('front').pos).toEqual({ x: 2, y: -3, z: 1 });
    expect(get('back').pos).toEqual({ x: 2, y: 13, z: 1 });
    expect(get('floor').pos).toEqual({ x: 2, y: 3, z: -1 });
    expect(get('ceiling').pos).toEqual({ x: 2, y: 3, z: 6 });
  });
  it('墙角二阶镜像同时翻转两轴', () => {
    expect(get('left', 'back').pos).toEqual({ x: -2, y: 13, z: 1 });
    expect(imgs).toHaveLength(REFLECTION_PATHS.length);
  });
  it('朝向随镜面翻转：朝左墙的音箱，其左墙镜像朝向房间', () => {
    expect(get('left').dir.x).toBeCloseTo(1);
    expect(get('right').dir.x).toBeCloseTo(1);
    expect(get('front').dir.x).toBeCloseTo(-1);
  });
  it('反射路径总比直达长', () => {
    const s = speaker({ x: 2, y: 3, z: 1 });
    const ac = roomAcoustics(DEFAULT_ROOM);
    const direct = directPath(s, listener).distance;
    for (const i of imageSources(s, s.yaw, DEFAULT_ROOM)) {
      expect(reflectionPath(i, s, listener, ac).distance).toBeGreaterThan(direct);
    }
  });
  it('贴墙时该墙反射更早到达、相对直达更强', () => {
    const ac = roomAcoustics(DEFAULT_ROOM);
    const measure = (x: number) => {
      const s = speaker({ x, y: 4, yaw: 90, ...OMNI });
      const d = directPath(s, listener);
      const r = reflectionPath(imageSources(s, s.yaw, DEFAULT_ROOM)[0], s, listener, ac);
      return { lag: r.delay - d.delay, ratio: r.gain / d.gain };
    };
    const near = measure(0.2);
    const far = measure(3.5);
    expect(near.lag).toBeLessThan(0.002);
    expect(far.lag).toBeGreaterThan(0.01);
    expect(near.ratio).toBeGreaterThan(far.ratio * 2);
  });
  it('音箱转向墙面：直达减弱，墙面反射增强', () => {
    const ac = roomAcoustics(DEFAULT_ROOM);
    const at = (yaw: number) => {
      const s = speaker({ x: 1.5, y: 4, yaw });
      return {
        direct: directPath(s, listener).gain,
        wall: reflectionPath(imageSources(s, yaw, DEFAULT_ROOM)[0], s, listener, ac).gain,
      };
    };
    expect(at(270).direct).toBeLessThan(at(90).direct * 0.5);
    expect(at(270).wall).toBeGreaterThan(at(90).wall * 2);
  });
});

describe('混响', () => {
  it('三种预设在标准教室中命中目标 RT60', () => {
    for (const p of Object.values(ROOM_PRESETS)) {
      expect(roomAcoustics({ ...DEFAULT_ROOM, preset: p.id }).rt60).toBeCloseTo(p.targetRt60, 5);
    }
  });
  it('房间变大时 RT60 与临界距离变长', () => {
    const big = roomAcoustics({ ...DEFAULT_ROOM, length: 20, width: 16, height: 6 });
    const std = roomAcoustics(DEFAULT_ROOM);
    expect(big.rt60).toBeGreaterThan(std.rt60 * 1.4);
    expect(big.criticalDistance).toBeGreaterThan(std.criticalDistance);
  });
  it('指向性越窄送入混响场的能量越少，且与朝向无关', () => {
    expect(directivityQ(OMNI)).toBeCloseTo(1, 2);
    expect(directivityQ(DEFAULT_CONE)).toBeGreaterThan(2);
    expect(lateSendGain(DEFAULT_CONE)).toBeLessThan(lateSendGain(OMNI));
  });
  it.each(Object.values(ROOM_PRESETS))('生成的脉冲响应实测 RT60 符合 $name', (p) => {
    const ac = roomAcoustics({ ...DEFAULT_ROOM, preset: p.id });
    const [l, r] = generateIr(irRequest(ac, 44100));
    for (const ch of [l, r]) {
      const rt = measureRt60(ch, 44100);
      expect(rt).toBeGreaterThan(p.targetRt60 * 0.82);
      expect(rt).toBeLessThan(p.targetRt60 * 1.18);
      expect(ch.every(Number.isFinite)).toBe(true);
    }
    // 混合时间之前留给镜像声源
    expect(l.slice(0, Math.floor(ac.mixingTime * 44100) - 1).every((v) => v === 0)).toBe(true);
  });
  it.each([63, 125, 250, 500, 1000, 2000, 4000])('混响电平符合临界距离理论与设计的高频倾斜：%i Hz', (f) => {
    const ac = roomAcoustics(DEFAULT_ROOM);
    const [l, r] = generateIr(irRequest(ac, 44100));
    // 频带内 |H|² = 滤波后能量 / 滤波器自身脉冲响应能量
    const power = (b: Float32Array) => {
      const y = Float32Array.from(b);
      filterInPlace(y, new Biquad('bandpass', 44100, f, 1.4), new Biquad('bandpass', 44100, f, 1.4));
      return y.reduce((s, v) => s + v * v, 0);
    };
    const unit = new Float32Array(44100);
    unit[0] = 1;
    const theory = (1 / ac.criticalDistance ** 2) * Math.exp((-13.8 * ac.mixingTime) / ac.rt60);
    // 高频按设计每倍频程递减 0.9 dB
    const tilt = -0.9 * Math.log2(Math.max(f, 125) / 500);
    expect(Math.abs(10 * Math.log10((power(l) + power(r)) / 2 / power(unit) / theory) - tilt)).toBeLessThan(2.5);
  });
});

it('offAxisAngle 考虑高度差', () => {
  const a = offAxisAngle({ x: 0, y: 0, z: 3 }, directionFromYaw(180), { x: 0, y: 3, z: 0 });
  expect(a).toBeCloseTo(45);
});
