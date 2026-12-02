import { useCallback, useState } from 'react';
import { api } from '../api';
import { BookingSheet } from '../components/BookingSheet';
import { WaitSheet } from '../components/WaitSheet';
import { CourtGrid, cellStates, markFetched, type Pick } from '../components/CourtGrid';
import { Empty, ErrorBox } from '../components/Sheet';
import { Rally, glowMove } from '../components/Rally';
import { ClubMap } from '../components/ClubMap';
import { useApp } from '../ctx';
import { errText, fmtTime, hoursText, localDate, useLoad, usePoll, type Availability, type Club } from '../lib';
import { LOCALE, t } from '../i18n';

export function Home() {
  const { club, me, toast } = useApp();
  const today = localDate(0, club.timezone);
  const [date, setDate] = useState(today);
  const [pick, setPick] = useState<Pick | null>(null);
  const [wait, setWait] = useState<Pick | null>(null);
  const windowDays = me?.contact?.is_member ? club.member_window_days : club.public_window_days;

  const { data: av, error, loading, reload } = useLoad(
    () => api.rpc<Availability>('availability', { p_club: club.id, p_date: date }).then(markFetched),
    [club.id, date, me?.user_id],
  );
  const quiet = useCallback(() => reload(true), [reload]);
  usePoll(quiet, 20000);

  // the hero card always looks at today
  // (reuses the grid's data when the grid is on today, so the page doesn't fetch today twice)
  const onToday = date === today;
  const otherAv = useLoad(() => onToday ? Promise.resolve(null)
    : api.rpc<Availability>('availability', { p_club: club.id, p_date: today }).then(markFetched), [club.id, today, onToday]);
  const todayAv = { data: onToday ? av : otherAv.data, reload: (q?: boolean) => (onToday ? Promise.resolve() : otherAv.reload(q)) };
  const ticker = tickerItems(todayAv.data, club);

  const days = Array.from({ length: club.member_window_days + 1 }, (_, i) => localDate(i, club.timezone));
  const fmt = (d: string, o: Intl.DateTimeFormatOptions) => new Date(d + 'T12:00:00+08:00').toLocaleDateString(LOCALE, { ...o, timeZone: club.timezone });
  const dayIdx = days.indexOf(date);
  const locked = dayIdx > windowDays;
  const after = av && !av.closed && Date.now() >= new Date(av.closes!).getTime();

  return (
    <>
      <div className="hero-band dark gridbg glow-host" onMouseMove={glowMove}>
        <span className="glow" aria-hidden />
        <section className="hero wrap" aria-labelledby="hero-title">
          <div>
            <h1 id="hero-title" className="wipe" aria-label={`${t('Ready when')} ${t('you are.')}`}>
              <span className="tx-speed" aria-hidden>{t('Ready when')}</span>
              <span className="tx-speed" aria-hidden>{t('you are.')}</span>
            </h1>
            <div className="row" style={{ gap: 10 }}>
              <a className="btn primary lg" href="#book" onClick={() => setDate(today)}>{t('Book a court')} <span aria-hidden>→</span></a>
              <a className="btn lg" href="#how">{t('How it works')}</a>
            </div>
          </div>
          <div className="hero-visual"><Rally label={t('A pickleball rally across a court')} /></div>
        </section>
      </div>

      <div className="over">
      <div className="ticker" role="status" aria-label={ticker.join('. ')}>
        <div className="ticker-run" aria-hidden>
          {/* two identical halves, each long enough to cover an ultrawide screen, so the -50% loop never shows a gap */}
          {Array.from({ length: 2 * TICKER_REPEAT }, (_, k) => ticker.map((x, i) => <span key={`${k}-${i}`}>{x} <i>✕</i></span>))}
        </div>
      </div>

      <section id="book" className="section wrap" aria-labelledby="book-title" style={{ scrollMarginTop: 68 }}>
        <div className="section-head">
          <h2 id="book-title" className="tx-grid">{t('Pick a time')}</h2>
          {me?.contact?.is_member && <span className="tag peri">{t('Member · books {n} days ahead', { n: club.member_window_days })}</span>}
        </div>

        <div className="days" role="group" aria-label={t('Day')}>
          {days.map((d, i) => {
            const locked = i > windowDays;
            return (
              <button key={d} className={`day ${locked ? 'locked' : ''}`} aria-pressed={d === date}
                onClick={() => { setDate(d); setPick(null); }} title={locked ? t('Members only') : undefined}>
                <small>{i === 0 ? t('Today') : fmt(d, { weekday: 'short' })}</small>
                <b>{fmt(d, { day: 'numeric' })}</b>
                <small>{locked ? t('Members') : fmt(d, { month: 'short' })}</small>
              </button>
            );
          })}
        </div>

        <div className="board dark gridbg br glow-host" onMouseMove={glowMove}>
          <span className="glow" aria-hidden />
          {error ? <ErrorBox text={errText(error)} onRetry={() => reload()} />
            : loading && !av ? <GridSkeleton />
            : av?.closed ? <Empty title={t('Closed this day')} />
            : after ? <Empty title={t('Closed for today')}>{t('Pick another day above.')}</Empty>
            : av && <div>
              {locked && <div className="note info" style={{ marginBottom: 14 }}><span>{t('Members book up to {m} days ahead. Everyone else, up to {p}.', { m: club.member_window_days, p: club.public_window_days })}</span></div>}
              <CourtGrid av={av} club={club} pick={pick} onPick={(p) => (locked ? toast(t('Members only this far ahead'), 'info') : setPick(p))} onMine={() => { location.hash = '/me'; }} onTaken={(p) => (locked ? undefined : setWait(p))} />
            </div>}
          <div className="legend" aria-hidden>
            <span><i className="l-open" />{t('Open')}</span>
            <span><i className="l-taken" />{t('Booked')}</span>
            <span><i className="l-peak" />{t('Peak')}</span>
            <span><i className="l-mine" />{t('Yours')}</span>
          </div>
        </div>
      </section>

      <section id="how" className="section wrap" aria-labelledby="how-title" style={{ scrollMarginTop: 68, borderTop: '1px solid var(--hair)' }}>
        <div className="section-head"><h2 id="how-title" className="tx-scan">{t('How it works')}</h2></div>
        <ol className="how">
          {['Tap an open slot', 'Type your code', 'Show it and play'].map((h, i) => (
            <li className="step" key={h}><span className="n" aria-hidden>{i + 1}</span><h3>{t(h)}</h3></li>
          ))}
        </ol>
      </section>

      {club.address && (
        <section id="find" className="section wrap" aria-labelledby="find-title" style={{ scrollMarginTop: 68, paddingTop: 0 }}>
          <div className={`card br find ${club.maps_url ? 'has-map' : ''}`}>
            <div className="find-info">
              <div>
                <h2 id="find-title">{club.address}</h2>
                {hoursText(club) && <p className="muted" style={{ marginTop: 10 }}>{t('Open daily, {h}', { h: hoursText(club) })}</p>}
              </div>
              <div className="row" style={{ gap: 10 }}>
                {club.maps_url && <a className="btn primary" href={club.maps_url} target="_blank" rel="noreferrer">{t('Open in Maps')}</a>}
                {club.phone && <a className="btn" href={`tel:${club.phone.replace(/\s/g, '')}`}>{club.phone}</a>}
              </div>
            </div>
            {club.maps_url && <ClubMap mapsUrl={club.maps_url} label={club.name} />}
          </div>
        </section>
      )}
      </div>

      {wait && av && <WaitSheet pick={wait} courtName={av.courts[wait.courtIdx]?.name ?? ''} onClose={() => setWait(null)} />}
      {pick && av && (
        <BookingSheet av={av} pick={pick} onClose={() => { setPick(null); reload(true); todayAv.reload(true); }} onChanged={quiet} />
      )}
    </>
  );
}

/** Live strip under the hero: each court's state right now, then opening hours. */
/** sets of ticker items per half of the strip (one set is ~900px wide) */
const TICKER_REPEAT = 5;

function tickerItems(av: Availability | null | undefined, club: Club): string[] {
  const hours = hoursText(club);
  const tail = hours ? [t('Open {h}', { h: hours })] : [];
  if (!av) return [t('Checking the courts'), ...tail];
  if (av.closed || Date.now() >= new Date(av.closes!).getTime()) return [t('Closed for today'), ...tail];
  const { times, cols } = cellStates(av, club);
  const g = club.granularity * 60e3, now = Date.now();
  const items = av.courts.map((c, ci) => {
    const col = cols[ci];
    const r = times.findIndex((x) => x <= now && now < x + g);
    if (r >= 0 && col[r].kind === 'free') return t('{court} open now', { court: c.name });
    const nx = col.findIndex((x) => x.kind === 'free' && !x.past);
    return nx >= 0 ? t('{court} free at {time}', { court: c.name, time: fmtTime(new Date(times[nx]).toISOString(), club.timezone) })
      : t('{court} full today', { court: c.name });
  });
  return [...items, ...tail];
}

function GridSkeleton() {
  return (
    <div className="grid" aria-busy="true" aria-label={t('Loading')}>
      {Array.from({ length: 27 }, (_, i) => <div key={i} className="skeleton" style={i % 3 === 0 ? { visibility: 'hidden' } : undefined} />)}
    </div>
  );
}
