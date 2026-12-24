import { useEffect, useRef } from 'react';
import type { DragEvent, PointerEvent } from 'react';
import { yawDelta, yawTowards } from '../core/acoustics';
import { GRID_STEP, audibleFrom, useLab } from '../core/lab';
import type { Lab } from '../core/lab';
import { HANDLE_DISTANCE, NODE_RADIUS, drawStage, handlePoint } from './drawStage';
import { Projection } from './projection';
import type { Camera } from './projection';

const PLAN: Camera = { az: 0, el: 90 };
const PAD = 46;

type Drag =
  | { kind: 'move'; id: number; dx: number; dy: number }
  | { kind: 'height'; id: number; startY: number; z: number }
  | { kind: 'rotate'; id: number }
  | { kind: 'orbit'; x: number; y: number; cam: Camera };

export function StageView({ lab }: { lab: Lab }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const view = useLab(lab, (s) => s.view);
  const ref = useRef({
    cam: { ...PLAN },
    iso: { az: -28, el: 34 } as Camera,
    drag: null as Drag | null,
    /** 正在拖拽的指针；多指触摸时忽略其余手指 */
    pointer: null as number | null,
    hover: null as number | null,
    projection: null as Projection | null,
    levels: Array<number>(8).fill(0),
  });

  useEffect(() => {
    const canvas = canvasRef.current!;
    const g = canvas.getContext('2d')!;
    const r = ref.current;
    let raf = 0;
    let prev = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - prev) / 1000);
      prev = now;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0 || height === 0) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.round(width * dpr);
      const ph = Math.round(height * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);

      const target = lab.state.view === 'plan' ? PLAN : r.iso;
      const k = 1 - Math.exp(-dt * 11);
      r.cam.az += yawDelta(r.cam.az, target.az) * k;
      r.cam.el += (target.el - r.cam.el) * k;
      r.projection = new Projection(lab.state.layout.room, r.cam, width, height, PAD);

      for (let i = 0; i < 8; i++) {
        const v = lab.engine.level(i);
        r.levels[i] = v > r.levels[i] ? v : r.levels[i] + (v - r.levels[i]) * (1 - Math.exp(-dt * 6));
      }
      drawStage(g, {
        state: lab.state,
        projection: r.projection,
        levels: r.levels,
        audible: audibleFrom(lab.state.mute, lab.state.solo),
        hover: r.drag ? null : r.hover,
        time: now / 1000,
        width,
        height,
        flat: Math.min(1, Math.max(0, (r.cam.el - 34) / 55.5)),
      });
    };
    raf = requestAnimationFrame(loop);

    // React 的 wheel 监听是被动的，无法阻止页面滚动
    const onWheel = (e: WheelEvent) => {
      const id = lab.state.selected;
      if (id === null) return;
      e.preventDefault();
      const dir = Math.sign(e.deltaY || e.deltaX);
      const pose = lab.poseOf(id);
      if (e.shiftKey) lab.place(id, { z: round(pose.z - dir * 0.05) }, true);
      else lab.place(id, { yaw: pose.yaw + dir * 5 }, true);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [lab]);

  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const b = canvasRef.current!.getBoundingClientRect();
    return [e.clientX - b.left, e.clientY - b.top];
  };

  /** 命中测试：先手柄（当前选中者优先），后主体 */
  const hit = (x: number, y: number): { id: number; handle: boolean } | null => {
    const p = ref.current.projection;
    if (!p) return null;
    const { selected } = lab.state;
    const near = ([a, b]: [number, number], d: number) => Math.hypot(a - x, b - y) <= d;
    if (selected !== null && near(handlePoint(p, lab.poseOf(selected)), 12)) return { id: selected, handle: true };
    const ids = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const dist = (id: number) => {
      const [a, b] = p.of(lab.poseOf(id));
      return Math.hypot(a - x, b - y);
    };
    const body = ids.filter((id) => dist(id) <= NODE_RADIUS + 4).sort((a, b) => dist(a) - dist(b))[0];
    if (body !== undefined) return { id: body, handle: false };
    const handle = ids.find((id) => near(handlePoint(p, lab.poseOf(id)), 8));
    return handle === undefined ? null : { id: handle, handle: true };
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const [x, y] = local(e);
    const r = ref.current;
    if (r.drag) return;
    const h = hit(x, y);
    r.pointer = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (!h) {
      if (lab.state.view === 'iso') r.drag = { kind: 'orbit', x, y, cam: { ...r.iso } };
      else lab.set({ selected: null });
      return;
    }
    lab.set({ selected: h.id });
    const pose = lab.poseOf(h.id);
    if (h.handle) {
      r.drag = { kind: 'rotate', id: h.id };
    } else if (e.shiftKey && lab.state.view === 'iso') {
      r.drag = { kind: 'height', id: h.id, startY: y, z: pose.z };
    } else {
      const at = r.projection!.unproject(x, y, pose.z);
      r.drag = { kind: 'move', id: h.id, dx: pose.x - at.x, dy: pose.y - at.y };
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const [x, y] = local(e);
    const r = ref.current;
    const p = r.projection;
    const d = r.drag;
    if (!p || (d && e.pointerId !== r.pointer)) return;
    if (!d) {
      const h = hit(x, y);
      r.hover = h?.id ?? null;
      e.currentTarget.style.cursor = h ? (h.handle ? 'crosshair' : 'grab') : lab.state.view === 'iso' ? 'move' : 'default';
      return;
    }
    // Alt 临时关闭吸附
    const snap = lab.state.gridSnap && !e.altKey;
    if (d.kind === 'move') {
      const at = p.unproject(x, y, lab.poseOf(d.id).z);
      lab.place(d.id, { x: snapTo(at.x + d.dx, snap), y: snapTo(at.y + d.dy, snap) }, true);
    } else if (d.kind === 'height') {
      lab.place(d.id, { z: snapTo(d.z + p.heightDelta(y - d.startY), snap) }, true);
    } else if (d.kind === 'rotate') {
      const pose = lab.poseOf(d.id);
      const yaw = yawTowards(pose, p.unproject(x, y, pose.z));
      lab.place(d.id, { yaw: snap ? Math.round(yaw / 15) * 15 : Math.round(yaw) }, true);
    } else {
      r.iso = {
        az: d.cam.az - (x - d.x) * 0.4,
        el: Math.min(75, Math.max(15, d.cam.el + (y - d.y) * 0.3)),
      };
    }
  };

  const endDrag = (e: PointerEvent) => {
    if (e.pointerId === ref.current.pointer) ref.current.drag = null;
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    const p = ref.current.projection;
    if (!file || !p) return;
    const [x, y] = local(e);
    const nearest = lab.state.layout.speakers
      .map((s) => ({ id: s.id, d: Math.hypot(p.of(s)[0] - x, p.of(s)[1] - y) }))
      .sort((a, b) => a.d - b.d)[0];
    if (nearest.d < HANDLE_DISTANCE * 1.5) void lab.loadFile(nearest.id, file);
    else lab.notify('请把音频文件拖到某只音箱上');
  };

  return (
    <canvas
      ref={canvasRef}
      className="stage-canvas"
      role="application"
      aria-label={view === 'plan' ? '教室平面视图' : '教室 2.5D 视图'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onPointerLeave={() => (ref.current.hover = null)}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    />
  );
}

const round = (v: number) => Math.round(v * 1000) / 1000;
const snapTo = (v: number, on: boolean) => (on ? Math.round(v / GRID_STEP) * GRID_STEP : Math.round(v * 100) / 100);
