import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';

type Mark = { label: string; top: number; h: number; col: number; cols: number };
type Tick = { top: number; live: boolean };
type Shape = { doc: number; vy: number; vh: number; marks: Mark[]; ticks: Tick[] };

/** A thin page map pinned to the right edge (desktop): labelled blocks for every [data-mm] section,
 *  a hairline per [data-mm-tick] row, and a window showing where you are. Click or drag to jump. */
export function Minimap() {
  const [s, setS] = useState<Shape | null>(null);
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef(false);

  useEffect(() => {
    let raf = 0;
    const measure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const doc = document.documentElement.scrollHeight, y = window.scrollY;
        const abs = (el: Element) => { const r = el.getBoundingClientRect(); return { top: r.top + y, h: r.height }; };
        setS({
          doc, vy: y, vh: window.innerHeight,
          marks: columns([...document.querySelectorAll<HTMLElement>('[data-mm]')].map((el) => ({ label: el.dataset.mm || '', ...abs(el), col: 0, cols: 1 }))),
          ticks: [...document.querySelectorAll<HTMLElement>('[data-mm-tick]')].map((el) => ({ top: abs(el).top, live: el.classList.contains('live') })),
        });
      });
    };
    measure();
    const mo = new MutationObserver(measure);
    mo.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => { cancelAnimationFrame(raf); mo.disconnect(); window.removeEventListener('scroll', measure); window.removeEventListener('resize', measure); };
  }, []);

  if (!s || s.doc <= s.vh * 1.08) return null;
  const pct = (v: number) => `${(v / s.doc) * 100}%`;
  const jump = (clientY: number) => {
    const r = rail.current!.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    window.scrollTo({ top: f * s.doc - s.vh / 2, behavior: drag.current ? 'auto' : 'smooth' });
  };

  return (
    <nav className="minimap" aria-label={t('Page map')}>
      <div ref={rail} className="mm-rail"
        onPointerDown={(e) => { drag.current = true; (e.target as HTMLElement).setPointerCapture?.(e.pointerId); jump(e.clientY); }}
        onPointerMove={(e) => drag.current && jump(e.clientY)}
        onPointerUp={() => { drag.current = false; }}>
        {s.marks.map((m, i) => (
          <div key={i} className="mm-mark" style={{ top: pct(m.top), height: pct(m.h), ['--c' as string]: m.col, ['--n' as string]: m.cols }}><span>{m.label}</span></div>
        ))}
        {s.ticks.map((k, i) => <i key={i} className={`mm-tick ${k.live ? 'live' : ''}`} style={{ top: pct(k.top) }} />)}
        <div className="mm-view" style={{ top: pct(s.vy), height: pct(s.vh) }} aria-hidden />
      </div>
    </nav>
  );
}

/** Sections that sit side by side (the two court lanes) share the rail in columns instead of stacking. */
function columns(ms: Mark[]): Mark[] {
  const rows: Mark[][] = [];
  for (const m of ms) {
    const row = rows.find((r) => Math.abs(r[0].top - m.top) < 6);
    if (row) row.push(m); else rows.push([m]);
  }
  return rows.flatMap((r) => r.map((m, i) => ({ ...m, col: i, cols: r.length })));
}
