import { useEffect, useRef } from 'react';
import type { PointerEvent } from 'react';
import { formatTime } from '../audio/timeline';
import type { Lab } from '../core/lab';
import { SECTIONS } from '../music/form';
import { SPEAKER_COLORS } from './theme';

/** 段落标签 + 8 路活动密度 + 播放头 */
export function Timeline({ lab }: { lab: Lab }) {
  const lanes = useRef<HTMLCanvasElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const scrub = useRef<number | null>(null);
  const total = lab.engine.duration;

  useEffect(() => {
    const canvas = lanes.current!;
    const draw = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const g = canvas.getContext('2d')!;
      g.scale(dpr, dpr);
      const lane = h / 8;
      lab.score.tracks.forEach((t, i) => {
        // 每像素累计发声强度
        const bins = new Float32Array(Math.max(1, Math.ceil(w)));
        for (const ev of t.events) {
          const a = Math.floor((ev.t / total) * w);
          const b = Math.min(bins.length, Math.ceil(((ev.t + ev.dur) / total) * w));
          for (let x = a; x < b; x++) bins[x] += ev.gain;
        }
        const max = Math.max(...bins) || 1;
        g.fillStyle = SPEAKER_COLORS[i];
        bins.forEach((v, x) => {
          if (v === 0) return;
          g.globalAlpha = 0.25 + 0.75 * Math.sqrt(v / max);
          g.fillRect(x, i * lane + 1, 1, lane - 2);
        });
      });
    };
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);

    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const t = scrub.current ?? lab.engine.position;
      if (head.current) {
        head.current.style.left = `${(t / total) * 100}%`;
        head.current.classList.toggle('end', t > total * 0.93);
      }
      if (tip.current && tip.current.textContent !== formatTime(t)) tip.current.textContent = formatTime(t);
      track.current?.setAttribute('aria-valuenow', String(Math.floor(t)));
      SECTIONS.forEach((s, i) => buttons.current[i]?.classList.toggle('on', t >= s.start && t < s.end));
    };
    loop();
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [lab, total]);

  const at = (e: PointerEvent) => {
    const b = track.current!.getBoundingClientRect();
    return Math.min(total - 0.01, Math.max(0, ((e.clientX - b.left) / b.width) * total));
  };

  return (
    <footer className="timeline">
      <div className="sections">
        {SECTIONS.map((s, i) => (
          <button
            key={s.id}
            ref={(el) => void (buttons.current[i] = el)}
            style={{ width: `${((s.end - s.start) / total) * 100}%` }}
            onClick={() => lab.engine.seek(s.start)}
            title={`跳到 ${s.name}（${formatTime(s.start)}）：${s.hint}`}
          >
            <b>{s.name}</b>
            <span>{formatTime(s.start)}</span>
          </button>
        ))}
      </div>
      <div
        ref={track}
        className="track"
        role="slider"
        tabIndex={0}
        aria-label="播放位置"
        aria-valuemin={0}
        aria-valuemax={total}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          scrub.current = at(e);
        }}
        onPointerMove={(e) => {
          if (scrub.current !== null) scrub.current = at(e);
        }}
        onPointerUp={() => {
          if (scrub.current !== null) lab.engine.seek(scrub.current);
          scrub.current = null;
        }}
        onPointerCancel={() => (scrub.current = null)}
        onLostPointerCapture={() => (scrub.current = null)}
        onKeyDown={(e) => {
          const step = e.key === 'ArrowRight' ? 5 : e.key === 'ArrowLeft' ? -5 : 0;
          if (!step) return;
          e.preventDefault();
          e.stopPropagation();
          lab.engine.seek(Math.min(total - 0.01, Math.max(0, lab.engine.position + step)));
        }}
      >
        <canvas ref={lanes} />
        <div className="playhead" ref={head}><span ref={tip}>00:00</span></div>
      </div>
    </footer>
  );
}
