import { useEffect, useRef, useState } from 'react';
import { gainToDb } from '../core/acoustics';
import { formatTime } from '../audio/timeline';
import { useLab } from '../core/lab';
import type { Lab } from '../core/lab';
import { SECTIONS, sectionAt } from '../music/form';

/** 乐段名拆成一到两行，每行都尽量撑满封套宽度 */
const TITLE_LINES: Record<string, string[]> = {
  interlude: ['Inter-', 'lude'],
  outHead: ['Out-', 'Head'],
};

/** 封套：当前乐段大字、时间与播放 */
export function Hero({ lab }: { lab: Lab }) {
  const playing = useLab(lab, (s) => s.playing);
  const waiting = useLab(lab, (s) => s.waiting);
  const progress = useLab(lab, (s) => s.progress);
  const timeRef = useRef<HTMLSpanElement>(null);
  const [section, setSection] = useState(SECTIONS[0]);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const t = lab.engine.position;
      setSection(sectionAt(t));
      setText(timeRef.current, formatTime(t));
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [lab]);

  const lines = TITLE_LINES[section.id] ?? section.name.split(' ');
  // Arial Black 平均字宽约 0.7 em；218 px 是封套内宽
  const size = Math.min(80, 218 / (Math.max(...lines.map((l) => l.length)) * 0.7));
  return (
    <header className="hero">
      <div className="brand">
        <strong>Venice Lagoon</strong>
        <span>8 声道声场实验台</span>
      </div>
      <div className="title" style={{ fontSize: size }} aria-label={section.name}>
        {lines.map((l) => <span key={l}>{l}</span>)}
      </div>
      <div className="clock">
        <b><span ref={timeRef}>00:00</span> <small>/ {formatTime(lab.engine.duration)}</small></b>
        <span>{section.hint}</span>
      </div>
      <div className="transport">
        <button className="btn play" onClick={() => void lab.togglePlay()} aria-pressed={playing} title="播放 / 暂停（空格）">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
            {playing || waiting ? <path d="M2 1h4v12H2zM8 1h4v12H8z" /> : <path d="M2 1l11 6-11 6z" />}
          </svg>
          {waiting ? `合成音色 ${Math.round(progress * 100)}%` : playing ? '暂停' : '播放'}
        </button>
        <button className="btn" onClick={() => lab.reset()} title="停止并回到开头">重置</button>
      </div>
    </header>
  );
}

/** 顶条：监听模式、主音量与电平 */
export function TopBar({ lab }: { lab: Lab }) {
  const monitor = useLab(lab, (s) => s.monitor);
  const crossfeed = useLab(lab, (s) => s.crossfeed);
  const master = useLab(lab, (s) => s.masterDb);
  return (
    <div className="topbar">
      <div className="monitor" role="group" aria-label="监听模式">
        <div className="seg">
          <button aria-pressed={monitor === 'headphones'} onClick={() => lab.setMonitor('headphones')} title="完整保留双耳线索">
            耳机 HRTF
          </button>
          <button aria-pressed={monitor === 'speakers'} onClick={() => lab.setMonitor('speakers')} title="加入轻度串扰并收束声场">
            2.0 音箱
          </button>
        </div>
        {monitor === 'speakers' && (
          <label className="mini">
            串扰收束
            <input type="range" min={0} max={1} step={0.05} value={crossfeed} onChange={(e) => lab.setMonitor('speakers', Number(e.target.value))} />
          </label>
        )}
      </div>

      <label className="mini">
        主音量 <output>{master > 0 ? '+' : ''}{master.toFixed(0)} dB</output>
        <input type="range" min={-30} max={12} step={1} value={master} onChange={(e) => lab.setMaster(Number(e.target.value))} />
      </label>
      <Meter lab={lab} />
    </div>
  );
}

function setText(el: HTMLElement | null, text: string) {
  if (el && el.textContent !== text) el.textContent = text;
}

const FLOOR = -54;
const toWidth = (db: number) => Math.min(100, Math.max(0, ((db - FLOOR) / -FLOOR) * 100));

/** 限制器之后的真实输出电平；削波灯表示限制器之前超过 0 dBFS（已被拦截） */
function Meter({ lab }: { lab: Lab }) {
  const refs = useRef<Record<string, HTMLElement | null>>({});
  useEffect(() => {
    let raf = 0;
    const show = [0, 0];
    const hold = [0, 0];
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const m = lab.engine.meter;
      [m.outL, m.outR].forEach((v, i) => {
        show[i] = Math.max(v, show[i] * 0.93);
        hold[i] = Math.max(v, hold[i] * 0.992);
        const el = refs.current;
        el[`bar${i}`]?.style.setProperty('width', `${toWidth(gainToDb(show[i]))}%`);
        el[`peak${i}`]?.style.setProperty('left', `${toWidth(gainToDb(hold[i]))}%`);
      });
      const peak = gainToDb(Math.max(...hold));
      setText(refs.current.read, peak <= FLOOR ? '−∞ dB' : `${peak.toFixed(1)} dB`);
      const gr = gainToDb(m.minGain);
      setText(refs.current.gr, gr < -0.1 ? `限制 ${gr.toFixed(1)}` : '限制 0.0');
      refs.current.gr?.classList.toggle('active', gr < -0.1);
      refs.current.clip?.classList.toggle('on', now - m.clippedAt < 1200);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [lab]);
  const set = (k: string) => (el: HTMLElement | null) => void (refs.current[k] = el);
  return (
    <div className="meter" aria-label="输出电平">
      <div className="meter-bars">
        {['L', 'R'].map((c, i) => (
          <div className="meter-row" key={c}>
            <i>{c}</i>
            <div className="meter-track">
              <div className="meter-bar" ref={set(`bar${i}`)} />
              <div className="meter-peak" ref={set(`peak${i}`)} />
            </div>
          </div>
        ))}
      </div>
      <div className="meter-info">
        <span ref={set('read')}>−∞ dB</span>
        <span ref={set('gr')} className="gr">限制 0.0</span>
      </div>
      <span ref={set('clip')} className="clip" title="限制器之前的信号超过 0 dBFS（输出已被限制在 −1 dBFS）">CLIP</span>
    </div>
  );
}
