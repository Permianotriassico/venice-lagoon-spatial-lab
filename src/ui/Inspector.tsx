import { useRef } from 'react';
import { directPath, directivityQ, gainToDb, normalizeYaw, roomAcoustics, yawTowards } from '../core/acoustics';
import { audibleFrom, useLab } from '../core/lab';
import type { Lab } from '../core/lab';
import { DEFAULT_CONE } from '../core/layouts';
import { TRACKS } from '../music/score';
import { Field } from './Field';
import { Icon, SPEAKER_COLORS } from './theme';

export function ChannelList({ lab }: { lab: Lab }) {
  const selected = useLab(lab, (s) => s.selected);
  const mute = useLab(lab, (s) => s.mute);
  const solo = useLab(lab, (s) => s.solo);
  const files = useLab(lab, (s) => s.files);
  const audible = audibleFrom(mute, solo);
  return (
    <section className="channels" aria-label="音箱列表">
      {TRACKS.map((t, i) => (
        <div
          key={t.id}
          className={`channel${selected === t.id ? ' on' : ''}${audible[i] ? '' : ' off'}`}
          style={{ '--c': SPEAKER_COLORS[i] } as React.CSSProperties}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files[0];
            if (f) void lab.loadFile(t.id, f);
          }}
        >
          <button className="channel-name" onClick={() => lab.set({ selected: t.id })} aria-pressed={selected === t.id}>
            <Icon id={t.id} />
            <span>{t.id}</span>
            <em>{files[i]?.name ?? t.name}</em>
          </button>
          <button className="tiny solo" aria-pressed={solo[i]} aria-label={`独奏 ${t.name}`} onClick={() => lab.toggle('solo', t.id)}>S</button>
          <button className="tiny mute" aria-pressed={mute[i]} aria-label={`静音 ${t.name}`} onClick={() => lab.toggle('mute', t.id)}>M</button>
        </div>
      ))}
      <button className={`channel-listener${selected === 0 ? ' on' : ''}`} aria-pressed={selected === 0} onClick={() => lab.set({ selected: 0 })}>
        听者位置与朝向
      </button>
    </section>
  );
}

export function Inspector({ lab }: { lab: Lab }) {
  const selected = useLab(lab, (s) => s.selected);
  if (selected === null) {
    return <section className="inspector empty">在平面图上点选一只音箱或听者，可在这里精调。</section>;
  }
  return selected === 0 ? <ListenerInspector lab={lab} /> : <SpeakerInspector lab={lab} id={selected} key={selected} />;
}

function Position({ lab, id }: { lab: Lab; id: number }) {
  const layout = useLab(lab, (s) => s.layout);
  const pose = id === 0 ? layout.listener : layout.speakers[id - 1];
  const { room } = layout;
  return (
    <>
      <Field label="X" unit="m" min={0.1} max={room.length - 0.1} step={0.01} value={pose.x} onChange={(x) => lab.place(id, { x })} />
      <Field label="Y" unit="m" min={0.1} max={room.width - 0.1} step={0.01} value={pose.y} onChange={(y) => lab.place(id, { y })} />
      <Field label="Z 高度" unit="m" min={0.1} max={room.height - 0.1} step={0.01} value={pose.z} onChange={(z) => lab.place(id, { z })} />
      <Field label="朝向" unit="°" min={0} max={359} step={1} digits={0} value={normalizeYaw(pose.yaw)} onChange={(yaw) => lab.place(id, { yaw })} />
    </>
  );
}

function ListenerInspector({ lab }: { lab: Lab }) {
  const headShadow = useLab(lab, (s) => s.headShadow);
  return (
    <section className="inspector" style={{ '--c': '#17181c' } as React.CSSProperties}>
      <h2>听者</h2>
      <Position lab={lab} id={0} />
      <button className="btn wide" onClick={() => lab.place(0, { yaw: 0 })}>面向黑板</button>
      <h3>人耳</h3>
      <Field label="背面遮挡" unit="%" min={0} max={100} step={5} digits={0} value={headShadow * 100} onChange={(v) => lab.setHeadShadow(v / 100)} />
      <p className="hint">背后的声音更轻、更闷；0% 为关闭。</p>
    </section>
  );
}

function SpeakerInspector({ lab, id }: { lab: Lab; id: number }) {
  const i = id - 1;
  const track = TRACKS[i];
  const layout = useLab(lab, (s) => s.layout);
  const levels = useLab(lab, (s) => s.layerLevels[i]);
  const file = useLab(lab, (s) => s.files[i]);
  const mute = useLab(lab, (s) => s.mute[i]);
  const solo = useLab(lab, (s) => s.solo[i]);
  const fileRef = useRef<HTMLInputElement>(null);
  const s = layout.speakers[i];
  const path = directPath(s, layout.listener);
  const ac = roomAcoustics(layout.room);
  // 直达/混响能量比：混响场电平由临界距离与指向性因数决定
  const drr = gainToDb(path.gain * ac.criticalDistance * Math.sqrt(directivityQ(s)));

  return (
    <section className="inspector" style={{ '--c': SPEAKER_COLORS[i] } as React.CSSProperties}>
      <h2>
        <Icon id={id} /> {id} · {track.name}
        <span className="spacer" />
        <button className="tiny solo" aria-pressed={solo} aria-label="独奏" onClick={() => lab.toggle('solo', id)}>S</button>
        <button className="tiny mute" aria-pressed={mute} aria-label="静音" onClick={() => lab.toggle('mute', id)}>M</button>
      </h2>
      <dl className="stats">
        <dt>距听者</dt><dd>{path.distance.toFixed(2)} m</dd>
        <dt>到达延时</dt><dd>{(path.delay * 1000).toFixed(1)} ms</dd>
        <dt>离轴角</dt><dd>{path.angle.toFixed(0)}°</dd>
        <dt>直达/混响</dt><dd>{drr > 0 ? '+' : ''}{drr.toFixed(1)} dB</dd>
      </dl>

      <Position lab={lab} id={id} />
      <button className="btn wide" onClick={() => lab.setSpeaker(id, { yaw: Math.round(yawTowards(s, layout.listener)) })}>
        对准听者
      </button>
      <Field label="音量" unit="dB" min={-40} max={12} step={0.5} digits={1} value={s.gainDb} onChange={(gainDb) => lab.setSpeaker(id, { gainDb })} />

      <h3>指向性</h3>
      <Field label="内锥角" unit="°" min={10} max={360} step={5} digits={0} value={s.coneInnerAngle} onChange={(v) => lab.setSpeaker(id, { coneInnerAngle: v, coneOuterAngle: Math.max(v, s.coneOuterAngle) })} />
      <Field label="外锥角" unit="°" min={10} max={360} step={5} digits={0} value={s.coneOuterAngle} onChange={(v) => lab.setSpeaker(id, { coneOuterAngle: v, coneInnerAngle: Math.min(v, s.coneInnerAngle) })} />
      <Field label="背向增益" min={0} max={1} step={0.01} value={s.coneOuterGain} onChange={(coneOuterGain) => lab.setSpeaker(id, { coneOuterGain })} />
      <div className="pair">
        <button className="btn" onClick={() => lab.setSpeaker(id, { coneInnerAngle: 40, coneOuterAngle: 130, coneOuterGain: 0.08 })}>窄</button>
        <button className="btn" onClick={() => lab.setSpeaker(id, DEFAULT_CONE)}>标准</button>
        <button className="btn" onClick={() => lab.setSpeaker(id, { coneInnerAngle: 360, coneOuterAngle: 360, coneOuterGain: 1 })}>全向</button>
      </div>

      <h3>声源</h3>
      {file ? (
        <div className="file">
          <p title={file.name}>{file.name}</p>
          <span>{file.duration.toFixed(1)} s，与时间轴同步，循环铺满</span>
        </div>
      ) : (
        track.layers.map((l, j) => (
          <Field key={l.id} label={l.name} unit="%" min={0} max={150} step={1} digits={0} value={levels[j] * 100} onChange={(v) => lab.setLayer(i, j, v / 100)} />
        ))
      )}
      <div className="pair">
        <button className="btn" onClick={() => fileRef.current?.click()}>{file ? '更换音频文件' : '用本地音频替换'}</button>
        {file && <button className="btn" onClick={() => lab.clearFile(id)}>恢复自带声源</button>}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="audio/*,.wav,.mp3,.ogg"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void lab.loadFile(id, f);
          e.target.value = '';
        }}
      />
    </section>
  );
}
