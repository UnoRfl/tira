import { useCallback, useState } from 'react';
import { api } from '../api';
import { BookingSheet } from '../components/BookingSheet';
import { CourtGrid, markFetched, nextOpen, type Pick } from '../components/CourtGrid';
import { BrandImg, Empty, ErrorBox } from '../components/Sheet';
import { useApp } from '../ctx';
import { errText, fmtTime, hoursText, localDate, peso, useLoad, usePoll, type Availability } from '../lib';
import { LOCALE, t } from '../i18n';

export function Home() {
  const { club, me, toast } = useApp();
  const today = localDate(0, club.timezone);
  const [date, setDate] = useState(today);
  const [pick, setPick] = useState<Pick | null>(null);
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
  const next = todayAv.data ? nextOpen(todayAv.data, club) : null;

  const days = Array.from({ length: club.member_window_days + 1 }, (_, i) => localDate(i, club.timezone));
  const fmt = (d: string, o: Intl.DateTimeFormatOptions) => new Date(d + 'T12:00:00+08:00').toLocaleDateString(LOCALE, { ...o, timeZone: club.timezone });
  const dayIdx = days.indexOf(date);
  const locked = dayIdx > windowDays;
  const after = av && !av.closed && Date.now() >= new Date(av.closes!).getTime();

  return (
    <>
      <section className="hero wrap" aria-labelledby="hero-title">
        <div>
          <span className="eyebrow">{t('Pickleball · {n} courts', { n: club.courts.length })}</span>
          <h1 id="hero-title">{t('Your court,')}<br /><em>{t('ready')}</em> {t('when you are.')}</h1>
          <p className="lead">{t('See both courts live, hold a slot in one tap and show your code at the desk.')}</p>
          <div className="row" style={{ gap: 12 }}>
            <a className="btn primary lg" href="#book">{t('Book a court')}</a>
            <a className="btn lg" href="#how">{t('How it works')}</a>
          </div>
          <div className="facts">
            <div><b>{peso(club.price_per_hour_cents)}</b><span>{t('per court-hour')}</span></div>
            {hoursText(club) && <div><b>{hoursText(club)}</b><span>{t('open daily')}</span></div>}
            <div><b>{t('{n} days', { n: club.public_window_days })}</b><span>{t('book ahead')}</span></div>
          </div>
        </div>
        <div className="hero-visual">
          <div className="hero-frame"><BrandImg name="hero.jpg" alt={t('Players on a pickleball court')} /></div>
          <a className="float-card" href="#book" onClick={() => setDate(today)}>
            <span className="sw" style={{ background: next ? (next.courtIdx ? 'var(--peri)' : 'var(--sage)') : 'var(--bg-deep)' }}>
              {next ? next.court.replace(/\D/g, '') : '–'}
            </span>
            <span>
              <small>{next ? t('Next open') : t('Today')}</small>
              <b>{next ? `${next.court} · ${fmtTime(next.start, club.timezone)}`
                : !todayAv.data ? '…'
                : todayAv.data.closed || Date.now() >= new Date(todayAv.data.closes!).getTime() ? t('Closed · book tomorrow')
                : t('All booked up')}</b>
            </span>
          </a>
        </div>
      </section>

      <section id="book" className="section wrap" aria-labelledby="book-title" style={{ scrollMarginTop: 72 }}>
        <div className="section-head">
          <div>
            <span className="eyebrow">{t('Live availability')}</span>
            <h2 id="book-title" style={{ marginTop: 10 }}>{t('Pick a time')}</h2>
          </div>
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

        <div className="card board">
          {error ? <ErrorBox text={errText(error)} onRetry={() => reload()} />
            : loading && !av ? <GridSkeleton />
            : av?.closed ? <Empty title={t('Closed this day')} />
            : after ? <Empty title={t('Closed for today')}>{t('Pick another day above.')}</Empty>
            : av && <>
              {locked && <div className="note info" style={{ marginBottom: 14 }}><span>{t('Members book up to {m} days ahead. Everyone else, up to {p}.', { m: club.member_window_days, p: club.public_window_days })}</span></div>}
              <CourtGrid av={av} club={club} pick={pick} onPick={(p) => (locked ? toast(t('Members only this far ahead'), 'info') : setPick(p))} onMine={() => { location.hash = '/me'; }} />
            </>}
          <div className="legend" aria-hidden>
            <span><i style={{ background: 'var(--surface)', boxShadow: '0 0 0 1px var(--hair)' }} />{t('Open')}</span>
            <span><i style={{ background: 'var(--bg-deep)' }} />{t('Booked')}</span>
            <span><i style={{ background: 'var(--lime)' }} />{t('Yours')}</span>
            <span><i className="dot" style={{ background: '#ff9a5c' }} />{t('Peak, verify first')}</span>
          </div>
        </div>
      </section>

      <section id="how" className="section wrap" aria-labelledby="how-title" style={{ scrollMarginTop: 72 }}>
        <div className="section-head"><div><span className="eyebrow">{t('Three steps')}</span><h2 id="how-title" style={{ marginTop: 10 }}>{t('How it works')}</h2></div></div>
        <div className="how">
          {[
            ['how-1.png', 'var(--sage)', 'Tap an open slot', 'It’s held for you while you finish.'],
            ['how-2.png', 'var(--peri)', 'Type your code', 'We email a 6-digit code. Only the first time.'],
            ['how-3.png', 'var(--peach)', 'Show it and play', club.dp?.enabled ? 'Peak and 2-hour slots are paid ahead by GCash. Others pay at the desk.' : 'Pay at the desk, then hit the court.'],
          ].map(([img, tint, h, s], i) => (
            <div className="step" key={img}>
              <div className="art" style={{ ['--tint' as any]: tint }}><BrandImg name={img} /></div>
              <div className="body"><small>0{i + 1}</small><h3>{t(h)}</h3><p className="muted small">{t(s)}</p></div>
            </div>
          ))}
        </div>
      </section>

      {club.address && (
        <section id="find" className="section wrap" aria-labelledby="find-title" style={{ scrollMarginTop: 72 }}>
          <div className="card find">
            <div>
              <span className="eyebrow">{t('Find us')}</span>
              <h2 id="find-title" style={{ marginTop: 10 }}>{club.address}</h2>
              <p className="muted small" style={{ marginTop: 8 }}>{hoursText(club) && t('Open daily, {h}', { h: hoursText(club) })}</p>
            </div>
            <div className="row" style={{ gap: 12 }}>
              {club.maps_url && <a className="btn primary" href={club.maps_url} target="_blank" rel="noreferrer">{t('Open in Maps')}</a>}
              {club.phone && <a className="btn" href={`tel:${club.phone.replace(/\s/g, '')}`}>{club.phone}</a>}
            </div>
          </div>
        </section>
      )}

      {pick && av && (
        <BookingSheet av={av} pick={pick} onClose={() => { setPick(null); reload(true); todayAv.reload(true); }} onChanged={quiet} />
      )}
    </>
  );
}

function GridSkeleton() {
  return (
    <div className="grid" aria-busy="true" aria-label={t('Loading')}>
      {Array.from({ length: 27 }, (_, i) => <div key={i} className="skeleton" style={i % 3 === 0 ? { visibility: 'hidden' } : undefined} />)}
    </div>
  );
}
