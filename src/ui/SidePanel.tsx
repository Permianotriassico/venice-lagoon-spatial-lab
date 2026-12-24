import { useRef } from 'react';
import { ROOM_LIMITS, ROOM_PRESETS, roomAcoustics } from '../core/acoustics';
import { SNAPSHOT_IDS, useLab } from '../core/lab';
import type { Lab } from '../core/lab';
import { LAYOUT_PRESETS, exportLayout, importLayout } from '../core/layouts';
import type { LayoutPresetId } from '../core/layouts';
import type { RoomPresetId } from '../core/types';
import { TRACK_NAMES } from '../music/score';
import { Field } from './Field';

export function SidePanel({ lab }: { lab: Lab }) {
  const room = useLab(lab, (s) => s.layout.room);
  const active = useLab(lab, (s) => s.activeSnapshot);
  const fileRef = useRef<HTMLInputElement>(null);
  const ac = roomAcoustics(room);

  const download = () => {
    const blob = new Blob([exportLayout(lab.state.layout, TRACK_NAMES)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `venice-lagoon-layout-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const open = async (file: File | undefined) => {
    if (!file) return;
    try {
      lab.applyLayout(importLayout(await file.text()));
      lab.notify('布局已导入');
    } catch (e) {
      lab.notify(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  return (
    <aside className="side">
      <section>
        <h2>布局快照</h2>
        <div className="snaps">
          {SNAPSHOT_IDS.map((id, i) => (
            <div key={id} className={active === id ? 'snap on' : 'snap'}>
              <button className="snap-go" aria-pressed={active === id} onClick={() => lab.recallSnapshot(id)} title={`切换到 ${id}（数字键 ${i + 1}）`}>
                {id}
              </button>
              <button className="snap-save" onClick={() => lab.saveSnapshot(id)} title={`把当前摆位存入 ${id}（Shift+${i + 1}）`}>
                存入
              </button>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2>经典布局</h2>
        <div className="list">
          {(Object.keys(LAYOUT_PRESETS) as LayoutPresetId[]).map((id) => (
            <button key={id} className="row-btn" onClick={() => lab.applyPreset(id)} title={LAYOUT_PRESETS[id].hint}>
              {LAYOUT_PRESETS[id].name}
            </button>
          ))}
        </div>
      </section>

      <section>
        <h2>教室</h2>
        <Field label="长 X" unit="m" step={0.1} digits={1} min={ROOM_LIMITS.length[0]} max={ROOM_LIMITS.length[1]} value={room.length} onChange={(length) => lab.setRoom({ length })} />
        <Field label="宽 Y" unit="m" step={0.1} digits={1} min={ROOM_LIMITS.width[0]} max={ROOM_LIMITS.width[1]} value={room.width} onChange={(width) => lab.setRoom({ width })} />
        <Field label="高 Z" unit="m" step={0.1} digits={1} min={ROOM_LIMITS.height[0]} max={ROOM_LIMITS.height[1]} value={room.height} onChange={(height) => lab.setRoom({ height })} />
        <select aria-label="声学环境" value={room.preset} onChange={(e) => lab.setRoom({ preset: e.target.value as RoomPresetId })}>
          {Object.values(ROOM_PRESETS).map((p) => (
            <option key={p.id} value={p.id}>{p.name}（≈{p.targetRt60} s）</option>
          ))}
        </select>
        <dl className="stats">
          <dt>RT60</dt><dd>{ac.rt60.toFixed(2)} s</dd>
          <dt>体积</dt><dd>{ac.volume.toFixed(0)} m³</dd>
          <dt>临界距离</dt><dd>{ac.criticalDistance.toFixed(2)} m</dd>
        </dl>
      </section>

      <section>
        <h2>实地部署</h2>
        <div className="pair">
          <button className="btn" onClick={download}>导出 JSON</button>
          <button className="btn" onClick={() => fileRef.current?.click()}>导入 JSON</button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            void open(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <p className="hint">原点在教室左前角地面。X 向右，Y 向后，Z 向上。朝向 0° 对着黑板，顺时针增加。</p>
      </section>
    </aside>
  );
}
