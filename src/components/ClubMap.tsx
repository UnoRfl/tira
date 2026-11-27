import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';

/** Small location map: OpenStreetMap tiles (free, no key) toned to Tira's black + volt, with a pin on the club.
 *  Coordinates come from the club's maps_url (`query=lat,lng`). Tapping it opens the full map. */
export function ClubMap({ mapsUrl, label }: { mapsUrl: string; label: string }) {
  const m = /query=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/.exec(decodeURIComponent(mapsUrl));
  const box = useRef<HTMLAnchorElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!m) return null;
  const lat = +m[1], lng = +m[2], z = 17, T = 256;
  // world pixel of the club at zoom z
  const n = 2 ** z;
  const px = ((lng + 180) / 360) * n * T;
  const r = (lat * Math.PI) / 180;
  const py = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n * T;
  // tiles covering the box, centred on the club
  const x0 = px - size.w / 2, y0 = py - size.h / 2;
  const tiles: { x: number; y: number; left: number; top: number }[] = [];
  if (size.w) {
    for (let tx = Math.floor(x0 / T); tx <= Math.floor((x0 + size.w) / T); tx++)
      for (let ty = Math.floor(y0 / T); ty <= Math.floor((y0 + size.h) / T); ty++)
        tiles.push({ x: tx, y: ty, left: tx * T - x0, top: ty * T - y0 });
  }
  return (
    <a ref={box} className="club-map br" href={mapsUrl} target="_blank" rel="noreferrer" aria-label={t('Open {place} in Maps', { place: label })}>
      <div className="cm-tiles" aria-hidden>
        {tiles.map((p) => (
          <img key={`${p.x}-${p.y}`} src={`https://tile.openstreetmap.org/${z}/${p.x}/${p.y}.png`} alt="" width={T} height={T}
            loading="lazy" decoding="async" referrerPolicy="strict-origin-when-cross-origin" style={{ left: p.left, top: p.top }} />
        ))}
      </div>
      <span className="cm-grid" aria-hidden />
      <span className="cm-pin" aria-hidden><i /><b /></span>
      <span className="cm-credit">© OpenStreetMap</span>
    </a>
  );
}
