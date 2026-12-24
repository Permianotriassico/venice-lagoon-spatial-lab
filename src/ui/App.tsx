import { useEffect } from 'react';
import { GRID_STEP, SNAPSHOT_IDS, useLab } from '../core/lab';
import type { Lab } from '../core/lab';
import { ChannelList, Inspector } from './Inspector';
import { SidePanel } from './SidePanel';
import { StageView } from './StageView';
import { Timeline } from './Timeline';
import { Hero, TopBar } from './TopBar';

export function App({ lab }: { lab: Lab }) {
  const view = useLab(lab, (s) => s.view);
  const gridSnap = useLab(lab, (s) => s.gridSnap);
  const notice = useLab(lab, (s) => s.notice);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => handleKey(lab, e);
    // 按钮和复选框在空格“松开”时触发点击，也需拦下
    const onKeyUp = (e: KeyboardEvent) => {
      const el = e.target;
      const clickable = el instanceof HTMLButtonElement || (el instanceof HTMLInputElement && el.type === 'checkbox');
      if (e.code === 'Space' && clickable) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [lab]);

  return (
    <div className="app">
      <Hero lab={lab} />
      <TopBar lab={lab} />
      <SidePanel lab={lab} />
      <main className="stage">
        <div className="stage-bar">
          <div className="seg">
            <button aria-pressed={view === 'plan'} onClick={() => lab.set({ view: 'plan' })}>平面</button>
            <button aria-pressed={view === 'iso'} onClick={() => lab.set({ view: 'iso' })}>2.5D</button>
          </div>
          <label className="check">
            <input type="checkbox" checked={gridSnap} onChange={(e) => lab.set({ gridSnap: e.target.checked })} />
            吸附 {GRID_STEP} m
          </label>
          <span className="keys">
            {view === 'iso'
              ? '拖空白处转动视角，按住 Shift 拖音箱改高度'
              : '拖动移动，拖圆点转向，方向键微调，Q / E 转向，R / F 升降'}
          </span>
        </div>
        <StageView lab={lab} />
        {notice && <div className={`notice ${notice.kind}`} role="status">{notice.text}</div>}
      </main>
      <div className="right">
        <ChannelList lab={lab} />
        <Inspector lab={lab} />
      </div>
      <Timeline lab={lab} />
    </div>
  );
}

function handleKey(lab: Lab, e: KeyboardEvent) {
  const el = e.target as HTMLElement;
  const input = el instanceof HTMLInputElement ? el.type : '';
  const typing = el instanceof HTMLSelectElement || input === 'text';
  // 滑杆聚焦时方向键归滑杆，其余快捷键照常
  if (typing || (input === 'range' && e.code.startsWith('Arrow')) || e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.code === 'Space') {
    // 与 DAW 一致：空格始终是播放/暂停；按钮用回车触发
    e.preventDefault();
    if (!e.repeat) void lab.togglePlay();
    return;
  }
  // 长按只对移动、转向有意义；开关和快照不随按键自动重复
  if (e.repeat && /^(Digit[1-4]|KeyS|KeyM)$/.test(e.code)) return;
  const digit = /^Digit([1-4])$/.exec(e.code);
  if (digit) {
    const id = SNAPSHOT_IDS[Number(digit[1]) - 1];
    if (e.shiftKey) lab.saveSnapshot(id);
    else lab.recallSnapshot(id);
    return;
  }

  const id = lab.state.selected;
  if (id === null) return;
  const pose = lab.poseOf(id);
  const step = lab.state.gridSnap ? GRID_STEP : e.shiftKey ? 0.25 : 0.05;
  const turn = e.shiftKey ? 15 : 5;
  const move = (patch: Partial<typeof pose>) => {
    e.preventDefault();
    lab.place(id, patch);
  };
  const r = (v: number) => Math.round(v * 1000) / 1000;
  switch (e.code) {
    case 'ArrowLeft': return move({ x: r(pose.x - step) });
    case 'ArrowRight': return move({ x: r(pose.x + step) });
    case 'ArrowUp': return move({ y: r(pose.y - step) });
    case 'ArrowDown': return move({ y: r(pose.y + step) });
    case 'KeyR': return move({ z: r(pose.z + step) });
    case 'KeyF': return move({ z: r(pose.z - step) });
    case 'KeyQ': return move({ yaw: pose.yaw - turn });
    case 'KeyE': return move({ yaw: pose.yaw + turn });
    case 'KeyS': return id > 0 ? lab.toggle('solo', id) : undefined;
    case 'KeyM': return id > 0 ? lab.toggle('mute', id) : undefined;
  }
}
