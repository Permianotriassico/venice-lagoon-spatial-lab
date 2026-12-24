import { useSyncExternalStore } from 'react';
import { SpatialAudioEngine } from '../audio/SpatialAudioEngine';
import type { FileSource } from '../audio/SpatialAudioEngine';
import { buildScore } from '../music/score';
import type { Score } from '../music/score';
import { AssetPool } from '../synth/assetPool';
import { DEFAULT_HEAD_SHADOW } from './acoustics';
import { DEFAULT_ROOM, buildPreset, cloneLayout, sanitizeLayout } from './layouts';
import type { LayoutPresetId } from './layouts';
import { SPEAKER_COUNT } from './types';
import type { Layout, ListenerConfig, MonitorMode, RoomConfig, SpeakerConfig } from './types';

export type SnapshotId = 'A' | 'B' | 'C' | 'D';
export const SNAPSHOT_IDS: SnapshotId[] = ['A', 'B', 'C', 'D'];
/** 0 = 听者，1–8 = 音箱 */
export type Selection = number | null;

export interface LabState {
  layout: Layout;
  selected: Selection;
  mute: boolean[];
  solo: boolean[];
  layerLevels: number[][];
  files: (FileSource | null)[];
  snapshots: Record<SnapshotId, Layout>;
  activeSnapshot: SnapshotId | null;
  gridSnap: boolean;
  view: 'plan' | 'iso';
  monitor: MonitorMode;
  crossfeed: number;
  /** 听者背面遮挡强度 0..1；属于听者本人，切换布局与快照时不变 */
  headShadow: number;
  masterDb: number;
  playing: boolean;
  /** 已按播放但素材仍在合成 */
  waiting: boolean;
  progress: number;
  notice: { text: string; kind: 'info' | 'error' } | null;
}

export const GRID_STEP = 0.25;

/** 状态与引擎的协调者。画布每帧直接读 state；React 只在需要时收到通知。 */
export class Lab {
  readonly score: Score = buildScore();
  readonly engine: SpatialAudioEngine;
  private readonly pool: AssetPool;
  state: LabState;
  private published: LabState;
  private readonly listeners = new Set<() => void>();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    const room = DEFAULT_ROOM;
    const layout = buildPreset('stage', room);
    this.state = this.published = {
      layout,
      selected: 4,
      mute: Array(SPEAKER_COUNT).fill(false),
      solo: Array(SPEAKER_COUNT).fill(false),
      layerLevels: this.score.tracks.map((t) => t.layers.map(() => 1)),
      files: Array(SPEAKER_COUNT).fill(null),
      snapshots: {
        A: cloneLayout(layout),
        B: buildPreset('octagon', room),
        C: buildPreset('rings', room),
        D: buildPreset('gallery', room),
      },
      activeSnapshot: 'A',
      gridSnap: false,
      view: 'plan',
      monitor: 'headphones',
      crossfeed: 0.5,
      headShadow: DEFAULT_HEAD_SHADOW,
      masterDb: 0,
      playing: false,
      waiting: false,
      progress: 0,
      notice: null,
    };
    const pool = (this.pool = new AssetPool(this.score.assets));
    pool.onProgress = (done, total) => this.set({ progress: done / total }, true);
    pool.ready.catch((e: unknown) => this.fail(e));
    this.engine = new SpatialAudioEngine(layout, this.score, pool);
    this.engine.onStatus = (s) => {
      this.set({ playing: s.playing });
      if (s.error) this.notify(s.error, 'error');
    };
  }

  // ---- 订阅

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  snapshot = () => this.published;

  /** @param quiet 高频更新（拖拽、进度）：React 端合并到约 15 Hz */
  set(patch: Partial<LabState>, quiet = false) {
    this.state = { ...this.state, ...patch };
    if (quiet) {
      this.flushTimer ??= setTimeout(() => this.publish(), 66);
    } else {
      this.publish();
    }
  }

  private publish() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.published = this.state;
    for (const fn of this.listeners) fn();
  }

  async dispose() {
    clearTimeout(this.flushTimer);
    clearTimeout(this.noticeTimer);
    this.listeners.clear();
    this.pool.dispose();
    await this.engine.dispose();
  }

  notify(text: string, kind: 'info' | 'error' = 'info') {
    clearTimeout(this.noticeTimer);
    this.set({ notice: { text, kind } });
    this.noticeTimer = setTimeout(() => this.set({ notice: null }), kind === 'error' ? 8000 : 3000);
  }

  private fail(e: unknown) {
    this.notify(e instanceof Error ? e.message : String(e), 'error');
  }

  // ---- 播控

  async togglePlay() {
    if (this.state.playing || this.state.waiting) {
      this.engine.pause();
      this.set({ waiting: false });
      return;
    }
    this.set({ waiting: true });
    try {
      await this.engine.play();
    } catch (e) {
      this.fail(e);
    }
    this.set({ waiting: false });
  }

  reset() {
    this.engine.reset();
    this.set({ waiting: false });
  }

  // ---- 布局

  private commit(layout: Layout, o: { teleport?: boolean; quiet?: boolean; snapshot?: SnapshotId | null } = {}) {
    const clean = sanitizeLayout(layout);
    this.engine.setLayout(clean, o.teleport);
    this.set({ layout: clean, activeSnapshot: o.snapshot ?? null }, o.quiet);
  }

  /** 移动/旋转音箱（1–8）或听者（0） */
  place(target: number, patch: Partial<ListenerConfig>, quiet = false) {
    if (target === 0) this.commit({ ...this.state.layout, listener: { ...this.state.layout.listener, ...patch } }, { quiet });
    else this.setSpeaker(target, patch, quiet);
  }

  poseOf(target: number): ListenerConfig {
    return target === 0 ? this.state.layout.listener : this.state.layout.speakers[target - 1];
  }

  setSpeaker(id: number, patch: Partial<SpeakerConfig>, quiet = false) {
    const { layout } = this.state;
    const speakers = layout.speakers.map((s) => (s.id === id ? { ...s, ...patch } : s));
    this.commit({ ...layout, speakers }, { quiet });
  }

  setRoom(patch: Partial<RoomConfig>) {
    const { layout } = this.state;
    this.commit({ ...layout, room: { ...layout.room, ...patch } });
  }

  applyPreset(id: LayoutPresetId) {
    this.commit(buildPreset(id, this.state.layout.room), { teleport: true });
  }

  applyLayout(layout: Layout) {
    this.commit(layout, { teleport: true });
  }

  saveSnapshot(id: SnapshotId) {
    this.set({
      snapshots: { ...this.state.snapshots, [id]: cloneLayout(this.state.layout) },
      activeSnapshot: id,
    });
    this.notify(`当前摆位已存入快照 ${id}`);
  }

  recallSnapshot(id: SnapshotId) {
    this.commit(cloneLayout(this.state.snapshots[id]), { teleport: true, snapshot: id });
  }

  // ---- 混音

  toggle(kind: 'mute' | 'solo', id: number) {
    const next = this.state[kind].map((v, i) => (i === id - 1 ? !v : v));
    this.set(kind === 'mute' ? { mute: next } : { solo: next });
    this.engine.setAudible(audibleFrom(this.state.mute, this.state.solo));
  }

  setLayer(track: number, layer: number, level: number) {
    const layerLevels = this.state.layerLevels.map((l, i) =>
      i === track ? l.map((v, j) => (j === layer ? level : v)) : l,
    );
    this.set({ layerLevels });
    this.engine.setLayerLevel(track, layer, level);
  }

  setMonitor(monitor: MonitorMode, crossfeed = this.state.crossfeed) {
    this.set({ monitor, crossfeed });
    this.engine.setMonitor(monitor, crossfeed);
  }

  setHeadShadow(headShadow: number) {
    this.set({ headShadow });
    this.engine.setHeadShadow(headShadow);
  }

  setMaster(db: number) {
    this.set({ masterDb: db });
    this.engine.setMasterDb(db);
  }

  async loadFile(id: number, file: File) {
    try {
      const info = await this.engine.loadFile(id - 1, file);
      if (!info) return;
      this.set({ files: this.state.files.map((f, i) => (i === id - 1 ? info : f)), selected: id });
      this.notify(`音箱 ${id} 已改用「${info.name}」${info.channels > 1 ? `（${info.channels} 声道已混为单声道）` : ''}`);
    } catch (e) {
      this.fail(e);
    }
  }

  clearFile(id: number) {
    this.engine.clearFile(id - 1);
    this.set({ files: this.state.files.map((f, i) => (i === id - 1 ? null : f)) });
  }
}

/** 有任意独奏时只听独奏轨；静音始终优先 */
export function audibleFrom(mute: readonly boolean[], solo: readonly boolean[]): boolean[] {
  const any = solo.some(Boolean);
  return mute.map((m, i) => !m && (!any || solo[i]));
}

export function useLab<T>(lab: Lab, select: (s: LabState) => T): T {
  return useSyncExternalStore(lab.subscribe, () => select(lab.snapshot()));
}
