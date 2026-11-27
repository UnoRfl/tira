import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';

const T = 256, ZMIN = 12, ZMAX = 19, Z0 = 16;
/** world pixel of a lat/lng at zoom z (Web Mercator) */
const world = (lat: number, lng: number, z: number) => {
  const n = 2 ** z * T, r = (lat * Math.PI) / 180;
  return { x: ((lng + 180) / 360) * n, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n };
};

/** Small location map: OpenStreetMap tiles (free, no key) toned to Tira's black + volt, with a pin on the club.
 *  Zoom with + / −, double-tap or pinch; drag to look around; ◎ recentres. Coordinates come from maps_url. */
export function ClubMap({ mapsUrl, label }: { mapsUrl: string; label: string }) {
  const m = /query=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/.exec(decodeURIComponent(mapsUrl));
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [z, setZ] = useState(Z0);
  const [pan, setPan] = useState({ x: 0, y: 0 });   // screen pixels the view is moved from the club
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!m) return null;
  const lat = +m[1], lng = +m[2];

  const zoom = (d: number) => {
    const nz = Math.min(ZMAX, Math.max(ZMIN, z + d));
    if (nz === z) return;
    setZ(nz);
    setPan((p) => ({ x: p.x * 2 ** (nz - z), y: p.y * 2 ** (nz - z) }));  // keep the same spot in the middle
  };

  const c = world(lat, lng, z);
  const x0 = c.x - size.w / 2 + pan.x, y0 = c.y - size.h / 2 + pan.y;
  const tiles: { x: number; y: number; left: number; top: number }[] = [];
  if (size.w) {
    const max = 2 ** z;
    for (let tx = Math.floor(x0 / T); tx <= Math.floor((x0 + size.w) / T); tx++)
      for (let ty = Math.floor(y0 / T); ty <= Math.floor((y0 + size.h) / T); ty++)
        if (ty >= 0 && ty < max) tiles.push({ x: ((tx % max) + max) % max, y: ty, left: tx * T - x0, top: ty * T - y0 });
  }

  const down = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.current.size === 2) { const [a, b] = [...ptrs.current.values()]; pinch.current = Math.hypot(a.x - b.x, a.y - b.y); }
  };
  const move = (e: React.PointerEvent) => {
    const prev = ptrs.current.get(e.pointerId);
    if (!prev) return;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.current.size === 1) setPan((p) => ({ x: p.x - (e.clientX - prev.x), y: p.y - (e.clientY - prev.y) }));
    else if (ptrs.current.size === 2 && pinch.current) {
      const [a, b] = [...ptrs.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d / pinch.current > 1.35) { zoom(1); pinch.current = d; }
      else if (d / pinch.current < 0.74) { zoom(-1); pinch.current = d; }
    }
  };
  const up = (e: React.PointerEvent) => { ptrs.current.delete(e.pointerId); if (ptrs.current.size < 2) pinch.current = 0; };

  return (
    <div ref={box} className="club-map br" role="img" aria-label={t('Map of {place}', { place: label })}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={() => zoom(1)}
      onWheel={(e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(e.deltaY < 0 ? 1 : -1); } }}>
      <div className="cm-tiles" aria-hidden>
        {tiles.map((p) => (
          <img key={`${z}-${p.x}-${p.y}-${p.left}`} src={`https://tile.openstreetmap.org/${z}/${p.x}/${p.y}.png`} alt="" width={T} height={T}
            draggable={false} decoding="async" referrerPolicy="strict-origin-when-cross-origin" style={{ left: p.left, top: p.top }} />
        ))}
      </div>
      <span className="cm-grid" aria-hidden />
      <span className="cm-pin" aria-hidden style={{ left: size.w / 2 - pan.x, top: size.h / 2 - pan.y }}><i /><b /></span>
      <div className="cm-zoom">
        <button type="button" onClick={() => zoom(1)} disabled={z >= ZMAX} aria-label={t('Zoom in')}>+</button>
        <button type="button" onClick={() => zoom(-1)} disabled={z <= ZMIN} aria-label={t('Zoom out')}>−</button>
        {(pan.x !== 0 || pan.y !== 0 || z !== Z0) && <button type="button" onClick={() => { setZ(Z0); setPan({ x: 0, y: 0 }); }} aria-label={t('Back to the club')}>◎</button>}
      </div>
      <span className="cm-credit">© OpenStreetMap</span>
    </div>
  );
}
