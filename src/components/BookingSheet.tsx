import { useEffect, useRef, useState } from 'react';
import { api, deviceToken } from '../api';
import { ProfileFields, ensureProfile, phoneOk, useApp } from '../ctx';
import { errText, fmtDayLong, fmtTime, peso, useNow, uuid, type Availability, type Booking } from '../lib';
import { isPrimePick, lengthsThatFit, type Pick } from './CourtGrid';
import { DpPay } from './DpPay';
import { BrandImg, Sheet, Spinner } from './Sheet';
import { SignIn } from './SignIn';
import { t } from '../i18n';

type Stage = 'pick' | 'verify' | 'confirm' | 'dp' | 'sent' | 'done';
const LEN: Record<number, string> = { 60: t('1 hour'), 90: t('1½ hours'), 120: t('2 hours') };
/** 2880 → "2 days", 240 → "4 h" */
export const ahead = (min: number) => (min >= 1440 && min % 1440 === 0 ? t('{n} days', { n: min / 1440 }) : t('{n} h', { n: Math.round(min / 60) }));

export function BookingSheet({ av, pick, onClose, onChanged }: {
  av: Availability; pick: Pick; onClose: () => void; onChanged: () => void;
}) {
  const { club, me, refreshMe } = useApp();
  const [dName, setDName] = useState('');
  const [dPhone, setDPhone] = useState('');
  const needDetails = !!me?.contact && (!me.contact.name?.trim() || !me.contact.phone);
  const fits = lengthsThatFit(av, club, pick);
  const [minutes, setMinutes] = useState<number>(fits[0] ?? club.slot_minutes[0]);
  const [stage, setStage] = useState<Stage>('pick');
  const [booking, setBookingRaw] = useState<Booking | null>(null);
  const [holdTotal, setHoldTotal] = useState(300);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const rid = useRef(uuid());
  const now = useNow(500);

  const setBooking = (b: Booking | null) => {
    setBookingRaw(b);
    if (b?.hold_expires_at) setHoldTotal(Math.max(1, Math.round((new Date(b.hold_expires_at).getTime() - Date.now()) / 1000)));
  };

  const court = av.courts[pick.courtIdx];
  const end = new Date(new Date(pick.start).getTime() + minutes * 60e3).toISOString();
  const price = (club.price_per_hour_cents * minutes) / 60;
  const prime = isPrimePick(av, club, pick, minutes);
  const signedIn = !!me?.profile;
  // already yours at an overlapping time on another court (groups do take both: warn, then let them)
  const p0 = new Date(pick.start).getTime(), p1 = p0 + minutes * 60e3;
  const overlap = av.courts.flatMap((ct) => ct.occupied.filter((o) => o.mine && o.booking_id !== booking?.id
    && new Date(o.start).getTime() < p1 && new Date(o.end).getTime() > p0).map((o) => ({ court: ct.name, ...o })))[0];
  const [both, setBoth] = useState(false);
  const left = booking?.hold_expires_at ? Math.max(0, Math.floor((new Date(booking.hold_expires_at).getTime() - now) / 1000)) : null;

  useEffect(() => {
    if (left === 0 && (stage === 'confirm' || stage === 'verify' || stage === 'dp') && booking) {
      setErr(errText({ code: 'hold_expired' }));
      setBooking(null); rid.current = uuid(); setStage('pick'); onChanged();
    }
  }, [left, stage, booking, onChanged]);

  async function hold(asGuest: boolean) {
    const b = await api.rpc<Booking>('hold_slot', {
      p_court: pick.courtId, p_start: pick.start, p_minutes: minutes, p_client_request_id: rid.current,
      ...(asGuest ? { p_device_token: deviceToken() } : {}),
    });
    setBooking(b);
    onChanged();
    return b;
  }

  function fail(e: unknown) { setErr(errText(e)); rid.current = uuid(); setBooking(null); setStage('pick'); onChanged(); }

  async function start() {
    setBusy(true); setErr('');
    try {
      if (signedIn) { await hold(false); setStage('confirm'); }
      else if (prime) setStage('verify');           // peak slots: verify before any hold
      else { await hold(true); setStage('verify'); } // hold for 3 min while they verify
    } catch (e) { fail(e); }
    finally { setBusy(false); }
  }

  async function afterVerify() {
    setBusy(true); setErr('');
    try {
      if (booking) {
        const r = await api.rpc<Booking & { error?: string }>('attach_contact', { p_booking: booking.id, p_device_token: deviceToken() });
        if (r.error) return fail({ code: r.error });
        setBooking(r); onChanged();
      } else {
        rid.current = uuid();
        await hold(false);
      }
      setStage('confirm');
    } catch (e) { fail(e); }
    finally { setBusy(false); }
  }

  async function confirm() {
    if (!booking) return;
    setBusy(true); setErr('');
    try {
      if (needDetails) { await ensureProfile(club.id, dName || me?.contact?.name || '', false, dPhone || me?.contact?.phone || null); await refreshMe(); }
      const b = await api.rpc<Booking>('confirm_booking', { p_booking: booking.id });
      if (b.status === 'awaiting_dp') { setBooking(b); setStage('dp'); }
      else { setBookingRaw(b); setStage('done'); }
      onChanged();
    } catch (e) { if ((e as any).code === 'hold_expired') fail(e); else setErr(errText(e)); }
    finally { setBusy(false); }
  }

  // leaving without closing (route change, sign-out): release the hold too
  const live = useRef({ booking, signedIn });
  live.current = { booking, signedIn };
  useEffect(() => () => {
    const { booking: b, signedIn: s } = live.current;
    if (b && b.status === 'held') {
      (s ? api.rpc('cancel_booking', { p_booking: b.id }) : api.rpc('release_hold', { p_booking: b.id, p_device_token: deviceToken() })).catch(() => undefined);
    }
  }, []);

  function close() {
    const b = booking; live.current.booking = null;   // the unmount cleanup must not release it twice
    if (b && b.status === 'held') {
      // signed in: cancel; guest: release the device's hold so the slot (and the guest) are free right away
      (signedIn ? api.rpc('cancel_booking', { p_booking: b.id })
        : api.rpc('release_hold', { p_booking: b.id, p_device_token: deviceToken() })).then(onChanged, () => undefined);
    }
    onClose();
  }

  const c = pick.courtIdx % 2;
  const SlotCard = (
    <div className={`slot-card c${c}`}>
      <span className="k">{court.name}</span>
      <span className="t">{fmtTime(pick.start, club.timezone)} – {fmtTime(end, club.timezone)}</span>
      <span className="d">{fmtDayLong(pick.start, club.timezone)}</span>
      <span className="p">{peso(booking?.price_cents ?? price)}</span>
    </div>
  );

  const Hold = left !== null && stage !== 'done' && (
    <div className="hold" aria-live="polite">
      <div className={`hold-bar ${left < 60 ? 'low' : ''}`}><i style={{ width: `${(left / holdTotal) * 100}%` }} /></div>
      <div className="hold-label"><span>{t('Held for you')}</span><span className="num">{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span></div>
    </div>
  );

  const title = { pick: t('Book this court'), verify: t('Verify your email'), confirm: t('Confirm booking'), dp: t('Pay the reservation fee'), sent: t('Fee sent'), done: t('You’re booked') }[stage];
  const paidFull = !!booking?.dp_cents && booking.dp_cents >= booking.price_cents;
  const dpDue = booking?.dp_cents ?? 0;
  const ticket = stage === 'done' || stage === 'sent';

  return (
    <Sheet onClose={close} title={title}>
      <div className="stack" style={{ gap: 18 }}>
        {ticket && booking ? (
          <>
            {stage === 'done' && <BrandImg name="success.png" className="success-art" />}
            {stage === 'sent' && <div className="note info"><span>{t('The desk checks your payment, then emails you.')}</span></div>}
            <div className="ticket" aria-label={t('Booking code {code}', { code: booking.ref_code })}>
              <div className={`stub ${stage === 'sent' ? 'wait' : ''}`}><small>{stage === 'sent' ? t('Waiting for the desk') : t('Show this at the desk')}</small><div className="code">{booking.ref_code}</div></div>
              <div className="tear" />
              <div className="info">
                <div><small>{t('Court')}</small><b>{booking.court_name}</b></div>
                <div><small>{t('Date')}</small><b>{fmtDayLong(booking.start, club.timezone).split(',').slice(0, 2).join(',')}</b></div>
                <div><small>{t('Time')}</small><b>{fmtTime(booking.start, club.timezone)} – {fmtTime(booking.end, club.timezone)}</b></div>
                {paidFull ? <div><small>{stage === 'sent' ? t('Sent by GCash') : t('Paid in full')}</small><b>{peso(booking.dp_cents!)}</b></div>
                : booking.dp_cents ? <>
                  <div><small>{t('Fee paid')}</small><b>{peso(booking.dp_cents)}</b></div>
                  <div><small>{t('At desk')}</small><b>{peso(booking.price_cents - booking.dp_cents)}</b></div>
                </> : <div><small>{t('Pay at desk')}</small><b>{peso(booking.price_cents)}</b></div>}
              </div>
            </div>
            <div className="row">
              <a className="btn grow" href="#/me" onClick={onClose}>{t('My bookings')}</a>
              <button className="btn primary grow" onClick={() => { onClose(); document.getElementById('book')?.scrollIntoView({ behavior: 'smooth' }); }}>{t('Book another')}</button>
            </div>
          </>
        ) : (
          <>
            {SlotCard}
            {Hold}
          </>
        )}

        {stage === 'pick' && (
          <>
            <div className="options" role="radiogroup" aria-label={t('Length')}>
              {club.slot_minutes.map((m) => (
                <button key={m} role="radio" aria-checked={minutes === m} className="option" disabled={!fits.includes(m)} onClick={() => setMinutes(m)}>
                  <b>{LEN[m] ?? `${m} min`}</b>
                  <span>{fits.includes(m) ? peso((club.price_per_hour_cents * m) / 60) : t('Not free')}</span>
                </button>
              ))}
            </div>
            {prime && !signedIn && <div className="note info"><span>{t('Peak time. Verify your email first.')}</span></div>}
            {overlap && (
              <div className="note warn stack" style={{ gap: 10 }}>
                <span>{t('You already have {court} at {time}.', { court: overlap.court, time: fmtTime(overlap.start, club.timezone) })}</span>
                <label className="check"><input type="checkbox" checked={both} onChange={(e) => setBoth(e.target.checked)} /><span>{t('Yes, I want both courts')}</span></label>
              </div>
            )}
            {err && <div className="note err">{err}</div>}
            <button className="btn primary lg block" onClick={start} disabled={busy || !fits.length || (!!overlap && !both)}>
              {busy ? <Spinner /> : signedIn ? `${t('Hold')} · ${peso(price)}` : t('Continue')}
            </button>
          </>
        )}

        {stage === 'verify' && (busy ? <div className="center"><Spinner /></div> : <SignIn onDone={afterVerify} />)}
        {stage === 'verify' && err && <div className="note err">{err}</div>}

        {stage === 'confirm' && (
          <>
            {needDetails && <ProfileFields name={dName || me?.contact?.name || ''} setName={setDName} phone={dPhone || me?.contact?.phone || ''} setPhone={setDPhone} />}
            {booking && <CodeField booking={booking} onChange={(b) => setBookingRaw(b)} />}
            {err && <div className="note err">{err}</div>}
            {dpDue > 0 && <div className="note info"><span>{dpDue >= (booking?.price_cents ?? price)
              ? t('This slot is paid ahead: {fee} by GCash or Maya.', { fee: peso(dpDue) })
              : t('{fee} reservation fee by GCash or Maya, taken off your total', { fee: peso(dpDue) })}</span></div>}
            <button className="btn accent lg block" onClick={confirm} disabled={busy || (needDetails && (!(dName || me?.contact?.name || '').trim() || !phoneOk(dPhone || me?.contact?.phone || '')))}>
              {busy ? <Spinner /> : dpDue > 0 ? t('Pay {fee}', { fee: peso(dpDue) }) : `${t('Confirm')} · ${peso(booking?.price_cents ?? price)}`}
            </button>
            {!dpDue && <p className="muted tiny" style={{ textAlign: 'center' }}>{t('Pay at the desk · free cancellation up to {t} before', { t: ahead(club.cancel_cutoff_min) })}</p>}
          </>
        )}

        {stage === 'dp' && booking && (
          <DpPay booking={booking} onDone={(b) => { setBookingRaw(b); setStage('sent'); onChanged(); }} />
        )}
      </div>
    </Sheet>
  );
}

/** Discount code: hidden behind a link until wanted; price on the slot card updates when it applies. */
function CodeField({ booking, onChange }: { booking: Booking; onChange: (b: Booking) => void }) {
  const [open, setOpen] = useState(!!booking.discount_code);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function apply(c: string) {
    setBusy(true); setErr('');
    try { onChange(await api.rpc<Booking>('apply_code', { p_booking: booking.id, p_code: c })); setCode(''); }
    catch (e) { setErr(errText(e)); }
    finally { setBusy(false); }
  }
  if (booking.discount_code) return (
    <div className="spread code-on"><span>{t('Code {code}', { code: booking.discount_code })} · <b className="num">−{peso((booking.list_cents ?? booking.price_cents) - booking.price_cents)}</b></span>
      <button type="button" className="btn sm ghost" disabled={busy} onClick={() => apply('')}>{t('Remove')}</button></div>
  );
  if (!open) return <button type="button" className="linkish" onClick={() => setOpen(true)}>{t('Have a code?')}</button>;
  return (
    <div className="stack" style={{ gap: 8 }}>
      <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); if (code.trim()) apply(code); }}>
        <input className="input grow" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder={t('Discount code')} aria-label={t('Discount code')} autoCapitalize="characters" />
        <button className="btn" disabled={busy || !code.trim()}>{busy ? <Spinner /> : t('Apply')}</button>
      </form>
      {err && <div className="note err">{err}</div>}
    </div>
  );
}
