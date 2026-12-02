import { useState } from 'react';
import { api } from '../api';
import { DpPay, dpLine } from '../components/DpPay';
import { ahead } from '../components/BookingSheet';
import { Empty, ErrorBox, Loading, Sheet, Spinner } from '../components/Sheet';
import { SignIn } from '../components/SignIn';
import { useApp } from '../ctx';
import { REASONS, STATUS_LABEL, errText, fmtDay, fmtTime, peso, useLoad, type Booking } from '../lib';
import { LOCALE, t } from '../i18n';

export function MyBookings() {
  const { me, club, toast, ask, refreshMe } = useApp();
  const { data, error, loading, reload } = useLoad(
    () => (me?.profile ? api.rpc<Booking[]>('my_bookings') : Promise.resolve([] as Booking[])),
    [me?.user_id, me?.profile],
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [paying, setPaying] = useState<Booking | null>(null);

  if (!me?.profile) {
    return (
      <section className="wrap section" style={{ maxWidth: 460 }}>
        <h2 className="tx-grid" style={{ margin: '0 0 22px' }}>{t('My bookings')}</h2>
        <div className="card"><SignIn onDone={() => reload()} /></div>
      </section>
    );
  }

  const now = Date.now();
  const liveHold = (b: Booking) => !!b.hold_expires_at && new Date(b.hold_expires_at).getTime() > now;
  const upcoming = (data ?? []).filter((b) => new Date(b.end).getTime() > now && (['confirmed', 'checked_in'].includes(b.status)
    || (b.status === 'held' && liveHold(b)) || (b.status === 'awaiting_dp' && (b.dp_status === 'submitted' || liveHold(b))))).reverse();
  const past = (data ?? []).filter((b) => !upcoming.includes(b));
  const courtIdx = (id: string) => Math.max(0, club.courts.findIndex((c) => c.id === id)) % 2;
  const dayPart = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleDateString(LOCALE, { ...o, timeZone: club.timezone });

  async function cancel(b: Booking) {
    const fee = b.dp_cents ?? 0;
    const before = club.dp?.refund_min ?? 2880;
    // paid and inside the no-refund window: they lose the fee, so say it plainly and make them tick it
    const lose = b.dp_status === 'verified' && fee > 0 && Date.now() > new Date(b.start).getTime() - before * 60e3;
    const back = fee > 0 && !lose && (b.dp_status === 'verified' || b.dp_status === 'submitted');
    const reason = await ask({
      title: t('Cancel booking?'),
      body: t('Cancel {court} at {time}?', { court: b.court_name, time: fmtTime(b.start) }),
      warn: lose ? t('Your {fee} reservation fee won’t be refunded. Refunds stop {t} before the game.', { fee: peso(fee), t: ahead(before) })
        : back ? t('Your {fee} reservation fee will be refunded.', { fee: peso(fee) }) : undefined,
      mustTick: lose ? t('I understand I lose {fee}', { fee: peso(fee) }) : undefined,
      reasons: REASONS.player.map((x) => t(x)), ok: lose ? t('Cancel and lose {fee}', { fee: peso(fee) }) : t('Cancel booking'),
    });
    if (reason === null) return;
    setBusyId(b.id);
    try { await api.rpc('cancel_booking', { p_booking: b.id, p_reason: reason }); toast(t('Booking cancelled')); reload(true); }
    catch (e) { toast(errText(e), 'err'); }
    finally { setBusyId(null); }
  }

  // a hold left behind by a refresh or Back can be finished here
  async function finish(b: Booking) {
    setBusyId(b.id);
    try {
      const r = await api.rpc<Booking>('confirm_booking', { p_booking: b.id });
      // a fee-required booking isn't booked yet: go straight to paying it
      if (r.status === 'awaiting_dp') { setPaying(r); toast(t('Pay the reservation fee to keep it'), 'info'); }
      else toast(`${t('Booked')} · ${r.ref_code}`);
    }
    catch (e) { toast(errText(e), 'err'); }
    finally { setBusyId(null); reload(true); }
  }
  async function letGo(b: Booking) {
    if (await ask({ title: t('Let this slot go?'), body: `${b.court_name} · ${fmtTime(b.start)}`, ok: t('Let go') }) === null) return;
    setBusyId(b.id);
    try { await api.rpc('cancel_booking', { p_booking: b.id }); toast(t('Hold released')); }
    catch (e) { toast(errText(e), 'err'); }
    finally { setBusyId(null); reload(true); }
  }

  const Item = ({ b, dim }: { b: Booking; dim?: boolean }) => {
    const canCancel = (b.status === 'confirmed' && now < new Date(b.start).getTime() - club.cancel_cutoff_min * 60e3)
      || (b.status === 'awaiting_dp' && b.dp_status === 'submitted' && !dim);
    const dpText = dpLine(b);
    return (
      <div className={`booking ${dim ? 'dim' : ''}`}>
        <div className={`date c${courtIdx(b.court_id)}`}><small>{dayPart(b.start, { weekday: 'short' })}</small><b>{dayPart(b.start, { day: 'numeric' })}</b></div>
        <div style={{ display: 'grid', gap: 3 }}>
          <div className="row" style={{ gap: 12 }}><span className="title">{b.court_name}</span><span className={`status ${dim && b.status === 'held' ? 'expired' : b.status}`}>{dim && b.status === 'held' ? STATUS_LABEL.expired : STATUS_LABEL[b.status] ?? b.status}</span></div>
          <div className="small muted">{fmtTime(b.start)} – {fmtTime(b.end)} · {peso(b.price_cents)}</div>
          {dpText && <div className="tiny muted">{dpText}</div>}
          {b.status === 'cancelled' && b.cancel_reason && <div className="tiny muted">“{b.cancel_reason}”</div>}
          <div className="ref">{b.ref_code}</div>
        </div>
        <div className="row actions">
          {b.status === 'held' && <>
            <button className="btn sm accent" disabled={busyId === b.id} onClick={() => finish(b)}>{busyId === b.id ? <Spinner /> : t('Confirm')}</button>
            <button className="btn sm ghost" disabled={busyId === b.id} onClick={() => letGo(b)}>{t('Let go')}</button>
          </>}
          {b.status === 'awaiting_dp' && b.dp_status === 'due' && !dim && <>
            <button className="btn sm accent" onClick={() => setPaying(b)}>{t('Pay')}</button>
            <button className="btn sm ghost" disabled={busyId === b.id} onClick={() => letGo(b)}>{t('Let go')}</button>
          </>}
          {canCancel && <button className="btn sm danger" disabled={busyId === b.id} onClick={() => cancel(b)}>{busyId === b.id ? <Spinner /> : t('Cancel')}</button>}
          {b.status === 'confirmed' && !canCancel && !dim && <span className="tiny faint">{t('Too late to cancel online. Ask the desk.')}</span>}
        </div>
      </div>
    );
  };

  return (
    <section className="wrap section stack" style={{ maxWidth: 720, gap: 28 }}>
      <div className="spread" style={{ alignItems: 'end' }}>
        <div>
          <h2 className="tx-grid">{t('My bookings')}</h2>
          <div className="row" style={{ marginTop: 10 }}>
            {me.contact?.is_member && <span className="tag peri">{t('Member')}</span>}
            {!!me.contact?.strikes && <span className="tag rose">{t(me.contact.strikes > 1 ? '{n} no-shows' : '{n} no-show', { n: me.contact.strikes })}</span>}
          </div>
        </div>
        <a className="btn accent" href="#/">{t('Book a court')}</a>
      </div>
      <label className="check promo-row">
        <input type="checkbox" checked={!!me.contact?.promo_opt_in}
          onChange={async (e) => { try { await api.rpc('set_promo', { p_opt_in: e.target.checked }); await refreshMe(); toast(e.target.checked ? t('Promos on') : t('Promos off')); } catch (er) { toast(errText(er), 'err'); } }} />
        <span>{t('Email me promos and open-play news')}</span>
      </label>
      {error ? <ErrorBox text={errText(error)} onRetry={() => reload()} />
        : loading && !data ? <Loading />
        : (
          <>
            <div className="stack">
              <h3>{t('Upcoming')}</h3>
              {upcoming.length ? <div className="list">{upcoming.map((b) => <Item key={b.id} b={b} />)}</div>
                : <div className="card"><Empty title={t('Nothing booked yet')}><a href="#/" className="link">{t('Find an open court')}</a></Empty></div>}
            </div>
            <Extras />
            {past.length > 0 && (
              <div className="stack">
                <h3>{t('History')}</h3>
                <div className="list">{past.map((b) => <Item key={b.id} b={b} dim />)}</div>
              </div>
            )}
          </>
        )}
      {paying && (
        <Sheet onClose={() => setPaying(null)} title={t('Pay the reservation fee')}>
          <DpPay booking={paying} onDone={() => { setPaying(null); toast(t('Sent · the desk will confirm')); reload(true); }} />
        </Sheet>
      )}
    </section>
  );
}

type Wallet = { member_until: string | null; is_member: boolean; packages: { name: string; hours_total: number; hours_left: number; expires_on: string }[] };
type Wait = { id: string; start: string; end: string; court_name: string | null; notified: boolean };

/** Package hours, membership, and slots they're waiting on. Shows nothing when there's nothing. */
function Extras() {
  const { me, club, toast } = useApp();
  const cid = me?.contact?.id;
  const w = useLoad(() => (cid ? api.rpc<Wallet>('contact_wallet', { p_contact: cid }) : Promise.resolve(null as unknown as Wallet)), [cid]);
  const q = useLoad(() => api.rpc<Wait[]>('my_waitlist', {}), []);
  const pk = w.data?.packages ?? [];
  const waits = q.data ?? [];
  if (!pk.length && !w.data?.is_member && !waits.length) return null;
  return (
    <div className="stack">
      {(pk.length > 0 || w.data?.is_member) && <h3>{t('Your plan')}</h3>}
      {(pk.length > 0 || w.data?.is_member) && (
        <div className="list">
          {w.data?.is_member && w.data.member_until && <div className="card spread"><b>{t('Member')}</b><span className="muted small">{t('until {date}', { date: fmtDay(w.data.member_until + 'T12:00:00+08:00') })}</span></div>}
          {pk.map((p, i) => (
            <div key={i} className="card spread"><span><b>{p.name}</b> <span className="muted small">· {t('use by {date}', { date: fmtDay(p.expires_on + 'T12:00:00+08:00') })}</span></span>
              <b className="num">{t('{n} h left', { n: Number(p.hours_left) })}</b></div>
          ))}
        </div>
      )}
      {waits.length > 0 && <h3>{t('Waiting for')}</h3>}
      {waits.length > 0 && (
        <div className="list">
          {waits.map((x) => (
            <div key={x.id} className="card spread">
              <span><b>{fmtTime(x.start, club.timezone)}</b> <span className="muted small">· {fmtDay(x.start)} · {x.court_name ?? t('Any court')}</span></span>
              {x.notified ? <a className="btn sm accent" href="#/">{t('It opened, book it')}</a>
                : <button className="btn sm" onClick={async () => { try { await api.rpc('leave_waitlist', { p_id: x.id }); q.reload(true); } catch (e) { toast(errText(e), 'err'); } }}>{t('Stop waiting')}</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
