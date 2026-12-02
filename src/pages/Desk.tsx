import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { SetPassword, SignIn } from '../components/SignIn';
import { DeskSearch, type Cmd } from '../components/DeskSearch';
import { Money, type MoneyView } from './Money';
import { Shop, ShiftBar } from './Shop';
import { dpLine } from '../components/DpPay';
import { Empty, ErrorBox, Loading, Sheet, Spinner } from '../components/Sheet';
import { useApp } from '../ctx';
import { t } from '../i18n';
import {
  REASONS, STATUS_LABEL, downloadCSV, type Club, errText, fmtDay, fmtTime, localDate, manilaISO, peso, useLoad, usePoll, uuid, type Booking,
} from '../lib';

type Day = { bookings: Booking[]; blackouts: { court_id: string; start: string; end: string; reason: string; id: string }[]; needs_review: Booking[]; dp_queue?: Booking[]; refunds?: Booking[] };
export type Tab = 'board' | 'dp' | 'review' | 'shop' | 'members' | 'block' | 'history' | 'report' | 'money';
export const TABS: Record<Tab, string> = { board: 'Today', dp: 'Fees', review: 'Review', shop: 'Sell', members: 'Members', block: 'Block courts', history: 'History', report: 'Report', money: 'Money' };
const METHODS = ['cash', 'gcash', 'maya', 'bank', 'card'] as const;
export const METHOD_LABEL: Record<string, string> = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', bank: 'Bank', card: 'Card', other: 'Other', package: 'Package' };
const toCollect = (b: Booking) => b.price_cents - (b.dp_status === 'verified' ? b.dp_cents ?? 0 : 0);

export function Desk() {
  const { me, club } = useApp();
  const [tab, setTab] = useState<Tab>('board');
  const [moneyView, setMoneyView] = useState<MoneyView>('overview');
  const [cmd, setCmd] = useState<Cmd | null>(null);
  const [pw, setPw] = useState(false);
  const [date, setDate] = useState(localDate(0, club.timezone));
  const isStaff = me?.role === 'staff' || me?.role === 'owner';
  const isOwner = me?.role === 'owner';
  const day = useLoad(() => (isStaff ? api.rpc<Day>('desk_day', { p_club: club.id, p_date: date }) : Promise.resolve(null as unknown as Day)), [date, club.id, isStaff]);
  const quiet = useCallback(() => { if (isStaff) day.reload(true); }, [day.reload, isStaff]);
  usePoll(quiet, 20000);

  if (!isStaff) return <StaffGate />;

  const review = day.data?.needs_review.length ?? 0;
  const dpCount = (day.data?.dp_queue?.filter((b) => b.dp_status === 'submitted').length ?? 0) + (day.data?.refunds?.length ?? 0);
  const showDp = !!club.dp?.enabled || !!day.data?.dp_queue?.length || !!day.data?.refunds?.length;
  const tabs = (Object.keys(TABS) as Tab[]).filter((k) => (k !== 'dp' || showDp) && (k !== 'money' || isOwner));
  const run = (c: Cmd) => {
    if (c.tab) setTab(c.tab);
    if (c.money) setMoneyView(c.money);
    if (c.k === 'password') { setPw(true); return; }
    if (c.k === 'signout') { api.signOut(); return; }
    setCmd({ ...c, n: Date.now() });
  };
  return (
    <section className="wrap section stack page-dark desk" style={{ gap: 22 }}>
      <div className="stack" style={{ gap: 18 }}>
        <div className="desk-head">
          <h2 className="tx-speed" style={{ fontSize: 'clamp(3.2rem, 8vw, 6rem)' }}>{t('Front desk')}</h2>
          <DeskSearch tabs={tabs} owner={isOwner} onRun={run} />
        </div>
        <div className="tabs" role="tablist">
          {tabs.map((k) => (
            <button key={k} role="tab" aria-pressed={tab === k} onClick={() => setTab(k)}>
              {t(TABS[k])}{k === 'review' && review > 0 && <span className="count">{review}</span>}
              {k === 'dp' && dpCount > 0 && <span className="count">{dpCount}</span>}
            </button>
          ))}
        </div>
      </div>
      <ShiftBar />
      {tab === 'board' && <Board date={date} setDate={setDate} day={day} cmd={cmd} />}
      {tab === 'dp' && <DpDesk day={day} />}
      {tab === 'review' && <Review day={day} />}
      {tab === 'shop' && <Shop />}
      {tab === 'members' && <Members cmd={cmd} />}
      {tab === 'block' && <Block onDone={() => day.reload(true)} />}
      {tab === 'history' && <History />}
      {tab === 'report' && <Report cmd={cmd} />}
      {tab === 'money' && isOwner && <Money view={moneyView} setView={setMoneyView} cmd={cmd} />}
      {pw && <Sheet onClose={() => setPw(false)} title={t('Desk password')}><SetPassword onDone={() => setPw(false)} /></Sheet>}
    </section>
  );
}

/** Separate staff sign-in: email + password (or a code for an existing account). Players signed in get a way out. */
function StaffGate() {
  const { me } = useApp();
  const player = !!me?.profile;
  return (
    <section className="wrap section page-dark">
      <div className="card br stack staff-gate" style={{ gap: 18 }}>
        <h2 className="tx-speed" style={{ fontSize: 'clamp(2.4rem, 6vw, 3.6rem)' }}>{t('Staff sign in')}</h2>
        {player ? (
          <div className="stack" style={{ gap: 14 }}>
            <div className="note warn"><span>{t('{email} is a player account.', { email: me?.contact?.email ?? '' })}</span></div>
            <button className="btn primary lg block" onClick={() => api.signOut()}>{t('Sign out and use a staff account')}</button>
          </div>
        ) : <SignIn staff onDone={() => undefined} />}
      </div>
    </section>
  );
}

function Board({ date, setDate, day, cmd }: { date: string; setDate: (d: string) => void; day: ReturnType<typeof useLoad<Day>>; cmd: Cmd | null }) {
  const { club, toast, ask } = useApp();
  const [ref, setRef] = useState('');
  const [found, setFound] = useState<Booking | null>(null);
  const [walkIn, setWalkIn] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [moving, setMoving] = useState<Booking | null>(null);
  const [paying, setPaying] = useState<{ b: Booking; msg: string } | null>(null);
  const now = Date.now();

  useEffect(() => {
    if (!cmd) return;
    if (cmd.k === 'walkin') setWalkIn(true);
    if (cmd.k === 'find' && cmd.v) { setRef(cmd.v); api.rpc<Booking>('desk_lookup', { p_club: club.id, p_ref: cmd.v }).then(setFound, (er) => { setFound(null); toast(errText(er), 'err'); }); }
    if (cmd.k === 'today') setDate(localDate(0, club.timezone));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmd?.n]);

  async function act(b: Booking, fn: string, args: Record<string, unknown>, msg: string) {
    setBusy(b.id);
    try { const r = await api.rpc<Booking>(fn, args); toast(msg); day.reload(true); if (found?.id === b.id) setFound(r); }
    catch (e) { toast(errText(e), 'err'); }
    finally { setBusy(null); }
  }

  async function noShow(b: Booking) {
    setBusy(b.id);
    try {
      const r = await api.rpc<Booking>('review_booking', { p_booking: b.id, p_no_show: true });
      toast(r.released_later ? t(r.released_later > 1 ? 'No-show · court freed + {n} later bookings' : 'No-show · court freed + {n} later booking', { n: r.released_later }) : t('No-show · court freed'));
      day.reload(true); if (found?.id === b.id) setFound(r);
    } catch (e) { toast(errText(e), 'err'); }
    finally { setBusy(null); }
  }

  async function lookup(e: React.FormEvent) {
    e.preventDefault();
    if (!ref.trim()) return;
    try { setFound(await api.rpc<Booking>('desk_lookup', { p_club: club.id, p_ref: ref })); }
    catch (er) { setFound(null); toast(errText(er), 'err'); }
  }

  const list = day.data?.bookings ?? [];
  const occ = list.reduce((s, b) => s + (new Date(b.end).getTime() - new Date(b.start).getTime()) / 60e3, 0);
  const hrs = dayHours(club, date);
  const openMin = Math.max(hrs.close - hrs.open, 60) * club.courts.length;
  const unpaid = list.filter((b) => b.paid_status === 'unpaid' && b.status !== 'needs_review').length;

  const Actions = ({ b }: { b: Booking }) => {
    const e = new Date(b.end).getTime();
    return (
      <div className="row" style={{ gap: 6 }}>
        {b.status === 'awaiting_dp' && <>
          <button className="btn sm accent" disabled={busy === b.id} onClick={() => act(b, 'verify_dp', { p_booking: b.id }, t('Fee confirmed · booked'))}>{t('Fee paid')}</button>
          <button className="btn sm danger" disabled={busy === b.id}
            onClick={async () => { const r = await ask({ title: t('Reject the fee?'), body: t('No fee from {name}? This frees the court.', { name: b.name || t('Guest') }), reasons: REASONS.fee.map((x) => t(x)), ok: t('Reject') });
              if (r !== null) act(b, 'reject_dp', { p_booking: b.id, p_reason: r }, t('Fee rejected · court freed')); }}>{t('No fee')}</button>
        </>}
        {b.status === 'needs_review' && <>
          <button className="btn sm accent" disabled={busy === b.id} onClick={() => act(b, 'check_in', { p_booking: b.id, p_paid: false }, t('Checked in'))}>{t('Arrived')}</button>
          <button className="btn sm danger" disabled={busy === b.id}
            onClick={async () => { if (await ask({ title: t('Mark as no-show?'), body: t("{name} didn't come? Frees the court and their later bookings today.", { name: b.name || t('Guest') }), ok: t('No-show') }) !== null) noShow(b); }}>{t('No-show')}</button>
        </>}
        {b.status === 'confirmed' && <>
          <button className="btn sm accent" disabled={busy === b.id} onClick={() => setPaying({ b, msg: t('Checked in and paid') })}>{t('Check in + paid')}</button>
          <button className="btn sm" disabled={busy === b.id} onClick={() => act(b, 'check_in', { p_booking: b.id, p_paid: false }, t('Checked in'))}>{t('Check in')}</button>
        </>}
        {b.status === 'checked_in' && b.paid_status === 'unpaid' && (
          <button className="btn sm accent" disabled={busy === b.id} onClick={() => setPaying({ b, msg: t('Marked paid') })}>{t('Mark paid')}</button>
        )}
        {(b.status === 'confirmed' || b.status === 'checked_in') && e > now && (
          <button className="btn sm" disabled={busy === b.id} onClick={() => setMoving(b)}>{t('Move')}</button>
        )}
        {b.status === 'confirmed' && e > now && (
          <button className="btn sm danger" disabled={busy === b.id}
            onClick={async () => { const r = await ask({ title: t('Cancel booking?'), body: t(b.source === 'online' ? "Cancel {name}'s booking? They'll be notified." : "Cancel {name}'s booking?", { name: b.name || t('Guest') }), reasons: REASONS.club.map((x) => t(x)), ok: t('Cancel booking') });
              if (r !== null) act(b, 'cancel_booking', { p_booking: b.id, p_reason: r }, t('Cancelled')); }}>{t('Cancel')}</button>
        )}
        {b.status === 'checked_in' && e > now && (
          <button className="btn sm danger" disabled={busy === b.id}
            onClick={async () => { const r = await ask({ title: t('Void booking?'), body: t("Void {name}'s booking and free the court?", { name: b.name || t('Guest') }), reasons: REASONS.void.map((x) => t(x)), ok: t('Void') });
              if (r !== null) act(b, 'cancel_booking', { p_booking: b.id, p_reason: r }, t('Booking voided')); }}>{t('Void')}</button>
        )}
      </div>
    );
  };

  const Row = ({ b }: { b: Booking }) => {
    const s = new Date(b.start).getTime(), e = new Date(b.end).getTime();
    return (
      <div className={`slotrow ${s <= now && now < e ? 'live' : ''}`}>
        <div className="t">{fmtTime(b.start).replace(' ', ' ')}<small>{t('{n} min', { n: (e - s) / 60e3 })}</small></div>
        <div className="stack" style={{ gap: 8 }}>
          <div className="spread" style={{ gap: 8 }}>
            <span className="who">{b.name || t('Guest')} {b.is_member && <span className="tag peri">M</span>} {!!b.strikes && <span className="tag rose">{b.strikes}×</span>}</span>
            <span className={`status ${b.status}`}>{STATUS_LABEL[b.status]}</span>
          </div>
          <div className="meta"><b>{b.ref_code}</b> · {b.paid_status === 'unpaid' ? t('{amount} to collect', { amount: peso(toCollect(b)) }) : t('{amount} paid', { amount: peso(b.price_cents) })}{b.source === 'desk' ? ` · ${t('walk-in')}` : ''}{b.discount_code ? ` · ${b.discount_code}` : ''}{b.series_id ? ` · ${t('weekly')}` : ''}{b.paid_method === 'package' ? ` · ${t('package')}` : ''}</div>
          {dpLine(b) && <div className="meta">{dpLine(b)}{b.dp_ref ? ` · ${t('ref {ref}', { ref: b.dp_ref })}` : ''}</div>}
          <Actions b={b} />
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="kpis">
        <div className="kpi" style={{ ['--k' as any]: 'var(--sage-deep)' }}><b>{list.length}</b><span>{t('bookings')}</span></div>
        <div className="kpi" style={{ ['--k' as any]: 'var(--peri-deep)' }}><b>{Math.round((occ / openMin) * 100)}%</b><span>{t('courts used')}</span></div>
        <div className="kpi" style={{ ['--k' as any]: 'var(--honey-deep)' }}><b>{unpaid}</b><span>{t('to collect')}</span></div>
        <div className="kpi" style={{ ['--k' as any]: 'var(--peach-deep)' }}><b>{day.data?.needs_review.length ?? 0}</b><span>{t('to review')}</span></div>
      </div>

      <div className="toolbar">
        <div className="datenav">
          <button className="btn icon" onClick={() => setDate(shift(date, -1))} aria-label={t('Previous day')}>‹</button>
          <b>{fmtDay(date + 'T12:00:00+08:00')}</b>
          <button className="btn icon" onClick={() => setDate(shift(date, 1))} aria-label={t('Next day')}>›</button>
          {date !== localDate(0) && <button className="btn sm ghost" onClick={() => setDate(localDate(0))}>{t('Today')}</button>}
        </div>
        <div className="row">
          <form onSubmit={lookup} className="search">
            <input className="input" placeholder={t('Code')} aria-label={t('Booking code')} value={ref} onChange={(e) => setRef(e.target.value)} />
            <button className="btn sm" style={{ height: 42 }}>{t('Find')}</button>
          </form>
          <button className="btn primary" style={{ height: 42 }} onClick={() => setWalkIn(true)}>{t('+ Walk-in')}</button>
        </div>
      </div>

      {found && (
        <div className="card stack" style={{ boxShadow: 'var(--clay), 0 0 0 2.5px var(--ink)' }}>
          <div className="spread"><h3>{found.name} <span className="faint num" style={{ letterSpacing: '.12em', marginLeft: 6 }}>{found.ref_code}</span></h3>
            <button className="btn icon" onClick={() => setFound(null)} aria-label={t('Close')}>✕</button></div>
          <div className="row small muted" style={{ gap: 16 }}>
            <span>{found.court_name}</span><span>{fmtDay(found.start)} · {fmtTime(found.start)} – {fmtTime(found.end)}</span>
            <span className={`status ${found.status}`}>{STATUS_LABEL[found.status]}</span><span>{found.phone || found.email}</span>
          </div>
          <Actions b={found} />
        </div>
      )}

      {day.error ? <ErrorBox text={errText(day.error)} onRetry={() => day.reload()} />
        : !day.data ? <Loading />
        : (
          <div className="desk-grid">
            {club.courts.map((c, i) => {
              const rows = list.filter((b) => b.court_id === c.id).map((b) => ({ t: b.start, b }));
              const blocks = (day.data?.blackouts ?? []).filter((x) => x.court_id === c.id).map((x) => ({ t: x.start, x }));
              const items = [...rows, ...blocks].sort((a, b) => a.t.localeCompare(b.t));
              return (
                <div key={c.id} className="lane">
                  <div className={`court-head c${i % 2}`}><i />{c.name}<small>{t('{n} booked', { n: rows.length })}</small></div>
                  {items.length ? items.map((it) => 'b' in it ? <Row key={it.b.id} b={it.b} /> : (
                    <div key={it.x.id + it.x.start} className="slotrow block">
                      <div className="t">{fmtTime(it.x.start)}<small>{t('to {time}', { time: fmtTime(it.x.end) })}</small></div>
                      <div className="spread"><span className="who">{it.x.reason}</span>
                        <button className="btn sm" onClick={async () => { if (await ask({ title: t('Reopen this court?'), body: `${it.x.reason || t('Blocked')} · ${fmtTime(it.x.start)} – ${fmtTime(it.x.end)}`, ok: t('Reopen'), danger: false }) === null) return; try { await api.rpc('remove_blackout', { p_blackout: it.x.id }); toast(t('Court reopened')); day.reload(true); } catch (er) { toast(errText(er), 'err'); } }}>{t('Reopen')}</button>
                      </div>
                    </div>
                  )) : <div className="inset center small muted" style={{ padding: 28 }}>{t('No bookings')}</div>}
                </div>
              );
            })}
          </div>
        )}

      {walkIn && <WalkIn date={date} list={list} onClose={() => setWalkIn(false)} onDone={() => { setWalkIn(false); day.reload(true); }} />}
      {paying && (
        <Sheet onClose={() => setPaying(null)} title={t('Paid how?')}>
          <div className="stack" style={{ gap: 14 }}>
            <div className="spread"><span className="field-k">{paying.b.name || t('Guest')}</span><b className="num">{peso(toCollect(paying.b))}</b></div>
            <div className="options methods" role="group" aria-label={t('Paid how?')}>
              {[...((paying.b.package_hours ?? 0) >= (new Date(paying.b.end).getTime() - new Date(paying.b.start).getTime()) / 36e5 ? ['package'] : []), ...METHODS].map((m) => (
                <button key={m} type="button" className="option" onClick={() => { const p = paying; setPaying(null); act(p.b, 'check_in', { p_booking: p.b.id, p_paid: true, p_method: m }, `${p.msg} · ${t(METHOD_LABEL[m])}`); }}>
                  <b>{t(METHOD_LABEL[m])}</b>{m === 'package' && <span>{t('{n} h left', { n: Number(paying.b.package_hours) })}</span>}</button>
              ))}
            </div>
          </div>
        </Sheet>
      )}
      {moving && <Move b={moving} onClose={() => setMoving(null)} onDone={(r) => { setMoving(null); day.reload(true); if (found?.id === r.id) setFound(r); }} />}
    </>
  );
}

const shift = (d: string, n: number) => {
  const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10);
};
/** Every start step (club.granularity) between that day's opening and closing. */
const steps = (club: Club, date: string) => {
  const { open, close } = dayHours(club, date);
  const step = club.granularity > 0 ? club.granularity : 60;
  const out: string[] = [];
  for (let m = open; m < close; m += step) out.push(toHm(m));
  return out;
};
const hmLabel = (hm: string) => fmtTime(manilaISO('2026-01-01', hm));
const toMin = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h * 60 + (m || 0); };
const toHm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
/** That day's opening hours in minutes from midnight (club.hours by weekday; 10:00–21:00 if missing). */
const dayHours = (club: Club, date: string) => {
  const wd = new Date(date + 'T12:00:00Z').getUTCDay();
  const h = club.hours?.find((x) => x.weekday === wd);
  return { open: toMin(h?.opens ?? '10:00'), close: toMin(h?.closes ?? '21:00') };
};
/** Start times every club.granularity minutes where a booking of `len` minutes still ends by closing;
 *  for today, not before the current step (so a slot already under way can still be booked). */
const startTimes = (club: Club, date: string, len: number, today: string, nowHm: string) => {
  const { open, close } = dayHours(club, date);
  const step = club.granularity > 0 ? club.granularity : 60;
  const from = date === today ? Math.max(open, Math.floor(toMin(nowHm) / step) * step) : open;
  const out: string[] = [];
  for (let m = open; m + len <= close; m += step) if (m >= from) out.push(toHm(m));
  return out;
};

function WalkIn({ date, list, onClose, onDone }: { date: string; list: Booking[]; onClose: () => void; onDone: () => void }) {
  const { club, toast } = useApp();
  const nowHm = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: club.timezone }).format(new Date());
  const lens = [...club.slot_minutes].sort((a, b) => a - b);
  const shortest = lens[0] ?? 60;
  const opts = startTimes(club, date, shortest, localDate(0, club.timezone), nowHm);
  const [court, setCourt] = useState(club.courts[0].id);
  const [pickStart, setStart] = useState(opts[0] ?? '');
  const [pickMinutes, setMinutes] = useState(shortest);
  // keep the picks valid as the clock moves: start on the list, length still ending by closing
  const start = opts.includes(pickStart) ? pickStart : opts[0] ?? '';
  const lenOpts = start ? lens.filter((m) => toMin(start) + m <= dayHours(club, date).close) : [];
  const minutes = lenOpts.includes(pickMinutes) ? pickMinutes : lenOpts[lenOpts.length - 1] ?? shortest;
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [rid] = useState(uuid);
  const [weeks, setWeeks] = useState(1);
  const [plan, setPlan] = useState<{ start: string; ok: boolean; why: string | null }[] | null>(null);
  useEffect(() => {
    setPlan(null);
    if (weeks < 2 || !start) return;
    let live = true;
    api.rpc<{ start: string; ok: boolean; why: string | null }[]>('plan_series', { p_court: court, p_start: manilaISO(date, start), p_minutes: minutes, p_weeks: weeks })
      .then((p) => { if (live) setPlan(p); }, () => undefined);
    return () => { live = false; };
  }, [weeks, court, start, minutes, date]);
  const clashes = plan?.filter((x) => !x.ok) ?? [];
  // starting within 15 min → checked in on the spot; later → a normal booking to check in on arrival
  const startsNow = !!start && new Date(manilaISO(date, start)).getTime() <= Date.now() + 15 * 60e3;
  // same person already on a court at an overlapping time (groups do book both courts, so warn only)
  const s0 = start ? new Date(manilaISO(date, start)).getTime() : 0, s1 = s0 + minutes * 60e3;
  const digits = (p?: string | null) => (p ?? '').replace(/\D/g, '').slice(-10);
  const clash = !!start && list.find((b) => ['confirmed', 'checked_in', 'awaiting_dp', 'held'].includes(b.status)
    && new Date(b.start).getTime() < s1 && new Date(b.end).getTime() > s0
    && ((name.trim().length > 2 && (b.name ?? '').trim().toLowerCase() === name.trim().toLowerCase()) || (digits(phone).length === 10 && digits(b.phone) === digits(phone))));

  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      if (weeks > 1) {
        const r = await api.rpc<{ made: number; skipped: number }>('create_series', { p_court: court, p_start: manilaISO(date, start), p_minutes: minutes, p_weeks: weeks, p_name: name, p_phone: phone, p_email: '' });
        toast(r.skipped ? t('{n} weeks booked · {m} skipped', { n: r.made, m: r.skipped }) : t('{n} weeks booked', { n: r.made })); onDone(); return;
      }
      const b = await api.rpc<Booking>('walk_in', { p_court: court, p_start: manilaISO(date, start), p_minutes: minutes, p_name: name, p_phone: phone, p_email: '', p_client_request_id: rid });
      toast(t('Walk-in booked · {code}', { code: b.ref_code })); onDone();
    } catch (er) { setErr(errText(er)); setBusy(false); }
  }

  return (
    <Sheet onClose={onClose} title={t('Walk-in or phone booking')}>
      <form className="stack" style={{ gap: 16 }} onSubmit={save}>
        <div className="options" role="radiogroup" aria-label={t('Court')}>
          {club.courts.map((c) => <button type="button" role="radio" key={c.id} className="option" aria-checked={court === c.id} onClick={() => setCourt(c.id)}><b>{c.name}</b></button>)}
        </div>
        <div className="row" style={{ gap: 12 }}>
          <label className="field grow"><span>{t('Start')}</span>
            <select className="input" value={start} onChange={(e) => setStart(e.target.value)}>{opts.map((h) => <option key={h} value={h}>{hmLabel(h)}</option>)}</select>
          </label>
          <label className="field grow"><span>{t('Length')}</span>
            <select className="input" value={minutes} onChange={(e) => setMinutes(+e.target.value)}>{lenOpts.map((m) => <option key={m} value={m}>{t('{n} min', { n: m })}</option>)}</select>
          </label>
        </div>
        <label className="field"><span>{t('Name')}</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <label className="field"><span>{t('Phone')}</span><input className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
        <label className="field"><span>{t('Repeat')}</span>
          <select className="input" value={weeks} onChange={(e) => setWeeks(+e.target.value)}>
            <option value={1}>{t('Just once')}</option>
            {[4, 8, 12, 26].map((n) => <option key={n} value={n}>{t('Every week for {n} weeks', { n })}</option>)}
          </select>
        </label>
        {weeks > 1 && plan && (clashes.length
          ? <div className="note warn"><span>{t('Taken, will skip: {dates}', { dates: clashes.map((x) => fmtDay(x.start)).join(', ') })}</span></div>
          : <div className="note info"><span>{t('All {n} weeks are free.', { n: weeks })}</span></div>)}
        {clash && <div className="note warn"><span>{t('{name} already has {court} at {time}.', { name: clash.name || t('Guest'), court: clash.court_name, time: fmtTime(clash.start) })}</span></div>}
        {err && <div className="note err">{err}</div>}
        <button className="btn primary lg block" disabled={busy || !name.trim() || !start}>{busy ? <Spinner /> : weeks > 1 ? t('Book {n} weeks', { n: plan ? plan.filter((x) => x.ok).length : weeks }) : t(startsNow ? 'Book and check in · {price}' : 'Book · {price}', { price: peso((club.price_per_hour_cents * minutes) / 60) })}</button>
      </form>
    </Sheet>
  );
}

function Move({ b, onClose, onDone }: { b: Booking; onClose: () => void; onDone: (r: Booking) => void }) {
  const { club, toast } = useApp();
  const tz = club.timezone;
  const hm = (iso: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(new Date(iso));
  const [date, setDate] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(b.start)));
  const [court, setCourt] = useState(b.court_id);
  const [pickStart, setStart] = useState(hm(b.start));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const nowHm = hm(new Date().toISOString());
  const len = (new Date(b.end).getTime() - new Date(b.start).getTime()) / 60e3;
  const opts = startTimes(club, date, len, localDate(0, tz), nowHm);
  const start = opts.includes(pickStart) ? pickStart : opts[0] ?? '';
  const same = court === b.court_id && manilaISO(date, start) === manilaISO(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(b.start)), hm(b.start));

  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const r = await api.rpc<Booking>('move_booking', { p_booking: b.id, p_court: court, p_start: manilaISO(date, start) });
      toast(t('Moved · {court} {time}', { court: r.court_name, time: fmtTime(r.start) })); onDone({ ...b, ...r });
    } catch (er) { setErr(errText(er)); setBusy(false); }
  }

  return (
    <Sheet onClose={onClose} title={b.name ? t('Move {name}', { name: b.name || t('Guest') }) : t('Move booking')}>
      <form className="stack" style={{ gap: 16 }} onSubmit={save}>
        <p className="small muted" style={{ margin: 0 }}>{t('Now: {court} · {day} · {start} – {end}', { court: b.court_name, day: fmtDay(b.start), start: fmtTime(b.start), end: fmtTime(b.end) })}</p>
        <div className="options" role="radiogroup" aria-label={t('Court')}>
          {club.courts.map((c) => <button type="button" role="radio" key={c.id} className="option" aria-checked={court === c.id} onClick={() => setCourt(c.id)}><b>{c.name}</b></button>)}
        </div>
        <div className="row" style={{ gap: 12 }}>
          <label className="field grow"><span>{t('Day')}</span>
            <input className="input" type="date" value={date} min={localDate(0, tz)} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </label>
          <label className="field grow"><span>{t('Start')}</span>
            <select className="input" value={start} onChange={(e) => setStart(e.target.value)}>{opts.map((h) => <option key={h} value={h}>{hmLabel(h)}</option>)}</select>
          </label>
        </div>
        {b.source === 'online' && <p className="tiny muted" style={{ margin: 0 }}>{t('They get an email with the new time.')}</p>}
        {err && <div className="note err">{err}</div>}
        <button className="btn primary lg block" disabled={busy || same || !start}>{busy ? <Spinner /> : t('Move booking')}</button>
      </form>
    </Sheet>
  );
}

function DpDesk({ day }: { day: ReturnType<typeof useLoad<Day>> }) {
  const { toast, ask } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const queue = day.data?.dp_queue ?? [];
  const refunds = day.data?.refunds ?? [];
  async function act(b: Booking, fn: string, args: Record<string, unknown>, msg: string) {
    setBusy(b.id);
    try { await api.rpc(fn, args); toast(msg); day.reload(true); }
    catch (e) { toast(errText(e), 'err'); }
    finally { setBusy(null); }
  }
  if (!queue.length && !refunds.length) return <div className="card"><Empty title={t('All clear')}>{t('No reservation fees to check.')}</Empty></div>;
  return (
    <div className="stack" style={{ gap: 22 }}>
      {queue.length > 0 && (
        <div className="stack">
          <h3>{t('To check')}</h3>
          <div className="list">
            {queue.map((b) => (
              <div key={b.id} className="person">
                <div className="avatar">{initials(b.name)}</div>
                <div>
                  <div className="row" style={{ gap: 8 }}><span className="who" style={{ fontFamily: 'var(--display)', fontWeight: 750 }}>{b.name}</span>
                    <b className="num">{peso(b.dp_cents ?? 0)}</b></div>
                  <div className="small muted">{b.court_name} · {fmtDay(b.start)} {fmtTime(b.start)} · {b.ref_code}</div>
                  {b.dp_status === 'submitted'
                    ? <div className="dp-ref">{t('Ref {ref}', { ref: b.dp_ref ?? '' })}</div>
                    : <div className="tiny faint">{b.hold_expires_at ? t('Not sent yet · until {time}', { time: fmtTime(b.hold_expires_at) }) : t('Not sent yet')}</div>}
                </div>
                <div className="row actions">
                  <button className="btn sm accent" disabled={busy === b.id} onClick={() => act(b, 'verify_dp', { p_booking: b.id }, t('Fee confirmed · booked'))}>{t('Paid')}</button>
                  <button className="btn sm danger" disabled={busy === b.id}
                    onClick={async () => { const r = await ask({ title: t('Reject the fee?'), body: t(b.dp_status === 'submitted' ? 'No payment with ref {ref}? This frees the court and counts as a strike.' : 'No payment with ref {ref}? This frees the court.', { ref: b.dp_ref ?? '—' }), reasons: REASONS.fee.map((x) => t(x)), ok: t('Reject') });
                      if (r !== null) act(b, 'reject_dp', { p_booking: b.id, p_reason: r }, t('Rejected · court freed')); }}>{t('Not found')}</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {refunds.length > 0 && (
        <div className="stack">
          <h3>{t('Refunds to send')}</h3>
          <div className="list">
            {refunds.map((b) => (
              <div key={b.id} className="person">
                <div className="avatar">{initials(b.name)}</div>
                <div>
                  <div className="row" style={{ gap: 8 }}><span className="who" style={{ fontFamily: 'var(--display)', fontWeight: 750 }}>{b.name}</span>
                    <b className="num">{peso(b.dp_cents ?? 0)}</b></div>
                  <div className="small muted">{[b.phone, b.email].filter(Boolean).join(' · ')}</div>
                  <div className="tiny faint">{t('Cancelled {day} {time}', { day: fmtDay(b.start), time: fmtTime(b.start) })}{b.dp_ref ? ` · ${t('ref {ref}', { ref: b.dp_ref })}` : ''}</div>
                </div>
                <div className="row actions">
                  <button className="btn sm accent" disabled={busy === b.id} onClick={() => act(b, 'settle_dp', { p_booking: b.id, p_outcome: 'refunded' }, t('Marked refunded'))}>{t('Refunded')}</button>
                  <button className="btn sm ghost" disabled={busy === b.id} onClick={async () => { if (await ask({ title: t('Keep the fee?'), body: t('{name} gets no refund.', { name: b.name || t('Guest') }), ok: t('Keep') }) !== null) act(b, 'settle_dp', { p_booking: b.id, p_outcome: 'forfeited' }, t('Fee kept')); }}>{t('Keep')}</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Review({ day }: { day: ReturnType<typeof useLoad<Day>> }) {
  const { toast, ask } = useApp();
  const list = day.data?.needs_review ?? [];
  async function decide(b: Booking, noShow: boolean) {
    if (noShow && await ask({ title: t('Mark as no-show?'), body: t('{name} gets a strike.', { name: b.name || t('Guest') }), ok: t('No-show') }) === null) return;
    try {
      const r = await api.rpc<Booking>('review_booking', { p_booking: b.id, p_no_show: noShow });
      toast(!noShow ? t('Marked as played') : r.released_later ? t(r.released_later > 1 ? 'No-show · {n} later bookings freed' : 'No-show · {n} later booking freed', { n: r.released_later }) : t('No-show recorded'));
      day.reload(true);
    }
    catch (e) { toast(errText(e), 'err'); }
  }
  if (!list.length) return <div className="card"><Empty title={t('All clear')}>{t('No one to review.')}</Empty></div>;
  return (
    <div className="list">
      {list.map((b) => (
        <div key={b.id} className="person">
          <div className="avatar">{initials(b.name)}</div>
          <div><div className="who" style={{ fontFamily: 'var(--display)', fontWeight: 750 }}>{b.name}</div>
            <div className="small muted">{b.court_name} · {fmtDay(b.start)} {fmtTime(b.start)} · {t('{n} strikes', { n: b.strikes ?? 0 })}</div></div>
          <div className="row actions">
            <button className="btn sm" onClick={() => decide(b, false)}>{t('They came')}</button>
            <button className="btn sm danger" onClick={() => decide(b, true)}>{t('No-show')}</button>
          </div>
        </div>
      ))}
    </div>
  );
}
const initials = (n?: string) => (n || '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

type Contact = { id: string; name: string; email: string | null; phone: string | null; is_member: boolean; member_until: string | null; strikes: number; verified: boolean; bookings: number; accounts: number; same_phone?: string[] };

function Members({ cmd }: { cmd: Cmd | null }) {
  const { club, toast, ask } = useApp();
  const [q, setQ] = useState(cmd?.k === 'people' ? cmd.v ?? '' : '');
  const res = useLoad(() => api.rpc<Contact[]>('search_contacts', { p_club: club.id, p_q: q }), [q]);
  const [edit, setEdit] = useState<Contact | null>(null);
  const [until, setUntil] = useState('');
  const [csv, setCsv] = useState(false);
  const [promo, setPromo] = useState(false);
  useEffect(() => {
    if (!cmd) return;
    if (cmd.k === 'people') setQ(cmd.v ?? '');
    if (cmd.k === 'csv') setCsv(true);
    if (cmd.k === 'promo') setPromo(true);
  }, [cmd?.n]);

  // one card per person: rows sharing a mobile number are probably one person with two emails
  const groups: Contact[][] = [];
  const seen = new Set<string>();
  for (const c of res.data ?? []) {
    if (seen.has(c.id)) continue;
    const g = [c, ...(res.data ?? []).filter((o) => o.id !== c.id && c.same_phone?.includes(o.id))];
    g.forEach((x) => seen.add(x.id));
    groups.push(g);
  }
  async function merge(g: Contact[]) {
    const [keep, ...rest] = [...g].sort((a, b) => (b.accounts - a.accounts) || (b.bookings - a.bookings));
    if (await ask({ title: t('Merge into one person?'), body: [keep, ...rest].map((x) => x.email || x.name).join(' + '), ok: t('Merge'), danger: false }) === null) return;
    try { for (const d of rest) await api.rpc('merge_contacts', { p_keep: keep.id, p_drop: d.id }); toast(t('Merged')); res.reload(true); }
    catch (e) { toast(errText(e), 'err'); }
  }

  async function save(c: Contact, d: string | null) {
    try { await api.rpc('set_member', { p_contact: c.id, p_until: d, p_ref: null }); toast(d ? t('Membership saved') : t('Membership removed')); setEdit(null); res.reload(true); }
    catch (e) { toast(errText(e), 'err'); }
  }

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row">
        <input className="input grow" placeholder={t('Search name, email or phone')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Search people')} />
        <button className="btn" onClick={() => setCsv(true)}>{t('Import CSV')}</button>
        <button className="btn" onClick={() => setPromo(true)}>{t('Promo email')}</button>
      </div>
      {res.error ? <ErrorBox text={errText(res.error)} /> : res.loading && !res.data ? <Loading /> : !res.data?.length ? <div className="card"><Empty title={t('No one found')} /></div> : (
        <div className="list">
          {groups.map((g) => { const c = g[0]; const strikes = g.reduce((s, x) => s + x.strikes, 0); return (
            <div key={c.id} className="person">
              <div className={`avatar ${g.some((x) => x.is_member) ? 'm' : ''}`}>{initials(c.name)}</div>
              <div>
                <div className="row" style={{ gap: 8 }}><span style={{ fontFamily: 'var(--display)', fontWeight: 750 }}>{c.name || '—'}</span>
                  {c.is_member && <span className="tag peri">{c.member_until ? t('Member → {date}', { date: c.member_until }) : t('Member')}</span>}
                  {strikes > 0 && <span className="tag rose">{t(strikes === 1 ? '{n} strike' : '{n} strikes', { n: strikes })}</span>}
                  {g.length > 1 && <span className="tag">{t('{n} emails', { n: g.length })}</span>}
                </div>
                <div className="small muted">{[...g.map((x) => x.email).filter(Boolean), c.phone].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="row actions">
                {g.length > 1 && edit?.id !== c.id && <button className="btn sm" onClick={() => merge(g)}>{t('Merge')}</button>}
                {edit?.id === c.id ? (
                  <>
                    <input type="date" className="input" style={{ height: 40, width: 160 }} value={until} onChange={(e) => setUntil(e.target.value)} aria-label={t('Member until')} />
                    <button className="btn sm primary" disabled={!until} onClick={() => save(c, until)}>{t('Save')}</button>
                    {c.is_member && <button className="btn sm danger" onClick={async () => { if (await ask({ title: t('Remove membership?'), body: c.name, ok: t('Remove') }) !== null) save(c, null); }}>{t('Remove')}</button>}
                  </>
                ) : (
                  <button className="btn sm" onClick={() => { setEdit(c); setUntil(c.member_until ?? shift(localDate(0), 365)); }}>{c.is_member ? t('Edit') : t('Make member')}</button>
                )}
              </div>
            </div>
          ); })}
        </div>
      )}
      {csv && <ImportCsv onClose={() => setCsv(false)} onDone={() => { setCsv(false); res.reload(true); }} />}
      {promo && <Promo onClose={() => setPromo(false)} />}
    </div>
  );
}

function ImportCsv({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { club, toast } = useApp();
  const [text, setText] = useState('name,email,phone,member_until\n');
  const [busy, setBusy] = useState(false);
  const rows = parseCsv(text);
  async function go() {
    setBusy(true);
    try { const r = await api.rpc<{ created: number; updated: number }>('import_contacts', { p_club: club.id, p_rows: rows }); toast(t('{created} added · {updated} updated', { created: r.created, updated: r.updated })); onDone(); }
    catch (e) { toast(errText(e), 'err'); setBusy(false); }
  }
  return (
    <Sheet onClose={onClose} title={t('Import people')}>
      <div className="stack">
        <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} />
        <textarea className="input small" style={{ fontFamily: 'ui-monospace, monospace' }} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="small muted">{t('{n} rows ready', { n: rows.length })}</div>
        <button className="btn primary lg block" disabled={busy || !rows.length} onClick={go}>{busy ? <Spinner /> : t('Import')}</button>
      </div>
    </Sheet>
  );
}
function parseCsv(t: string): Record<string, string>[] {
  const lines = t.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const split = (l: string) => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"').trim());
  const head = split(lines[0]).map((h) => h.toLowerCase());
  return lines.slice(1).map((l) => { const c = split(l); return Object.fromEntries(head.map((h, i) => [h, c[i] ?? ''])); }).filter((r) => r.name || r.email);
}

function Block({ onDone }: { onDone: () => void }) {
  const { club, toast, ask } = useApp();
  const [courts, setCourts] = useState<string[]>(club.courts.map((c) => c.id));
  const [date, setDate] = useState(localDate(1));
  const [from, setFrom] = useState(() => steps(club, localDate(1))[0] ?? '10:00');
  const [to, setTo] = useState(() => steps(club, localDate(1))[2] ?? '12:00');
  const [reason, setReason] = useState('');
  const [plan, setPlan] = useState<{ conflicts: (Booking & { kind: string })[] } | null>(null);
  const [res, setRes] = useState<Record<string, { action: 'cancel' | 'move'; court_id: string; start: string }>>({});
  const [busy, setBusy] = useState(false);
  const args = { p_club: club.id, p_courts: courts, p_start: manilaISO(date, from), p_end: manilaISO(date, to) };

  async function check() {
    setBusy(true);
    try {
      const p = await api.rpc<{ conflicts: (Booking & { kind: string })[] }>('plan_blackout', args);
      setPlan(p);
      setRes(Object.fromEntries(p.conflicts.filter((c) => c.kind === 'booking').map((c) => [c.id, { action: 'cancel' as const, court_id: c.court_id, start: '' }])));
    } catch (e) { toast(errText(e), 'err'); }
    finally { setBusy(false); }
  }
  async function apply() {
    const cancels = Object.values(res).filter((r) => r.action === 'cancel').length;
    if (await ask({ title: t('Block these courts?'), body: cancels ? t(cancels > 1 ? '{n} bookings get cancelled and emailed.' : '{n} booking gets cancelled and emailed.', { n: cancels }) : `${fmtDay(date + 'T12:00:00+08:00')} · ${hmLabel(from)} – ${hmLabel(to)}`, ok: t('Block courts'), danger: !!cancels }) === null) return;
    setBusy(true);
    const resolutions = Object.entries(res).map(([id, r]) => r.action === 'cancel' ? { booking_id: id, action: 'cancel' }
      : { booking_id: id, action: 'move', court_id: r.court_id, start: manilaISO(date, r.start) });
    try {
      await api.rpc('apply_blackout', { ...args, p_reason: reason, p_resolutions: resolutions });
      toast(t('Courts blocked')); setPlan(null); onDone();
    } catch (e: any) {
      toast(e.code === 'slot_taken' ? t('Something changed. Check again.') : errText(e), 'err'); setPlan(null);
    } finally { setBusy(false); }
  }
  const otherBlocks = plan?.conflicts.filter((c) => c.kind !== 'booking').length ?? 0;
  const moveReady = Object.values(res).every((r) => r.action === 'cancel' || r.start);
  const reset = () => setPlan(null);

  return (
    <div className="card stack block-card" style={{ gap: 18 }}>
      <div className="options" role="group" aria-label={t('Courts')}>
        {club.courts.map((c) => (
          <button key={c.id} className="option" aria-checked={courts.includes(c.id)} role="checkbox"
            onClick={() => { reset(); setCourts((s) => s.includes(c.id) ? s.filter((x) => x !== c.id) : [...s, c.id]); }}><b>{c.name}</b></button>
        ))}
      </div>
      <div className="row" style={{ gap: 12 }}>
        <label className="field grow"><span>{t('Date')}</span><input type="date" className="input" value={date} onChange={(e) => { reset(); setDate(e.target.value); }} /></label>
        <label className="field grow"><span>{t('From')}</span><select className="input" value={from} onChange={(e) => { reset(); setFrom(e.target.value); }}>{steps(club, date).map((h) => <option key={h} value={h}>{hmLabel(h)}</option>)}</select></label>
        <label className="field grow"><span>{t('To')}</span><select className="input" value={to} onChange={(e) => { reset(); setTo(e.target.value); }}>{[...steps(club, date).slice(1), toHm(dayHours(club, date).close)].map((h) => <option key={h} value={h}>{hmLabel(h)}</option>)}</select></label>
      </div>
      <label className="field"><span>{t('Reason')}</span><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('Tournament, repairs…')} /></label>
      {!plan ? (
        <button className="btn primary lg" disabled={busy || !courts.length || to <= from} onClick={check}>{busy ? <Spinner /> : t('Check for bookings')}</button>
      ) : (
        <div className="stack">
          {plan.conflicts.length === 0 ? <div className="note ok">{t('No bookings in the way.')}</div> : <div className="note info">{t(plan.conflicts.length > 1 ? '{n} bookings in the way' : '{n} booking in the way', { n: plan.conflicts.length })}</div>}
          {otherBlocks > 0 && <div className="note err">{t('Already blocked in this range.')}</div>}
          {plan.conflicts.filter((c) => c.kind === 'booking').map((c) => (
            <div key={c.id} className="inset stack" style={{ gap: 10 }}>
              <div><b>{c.name}</b> <span className="small muted">· {c.court_name} {fmtTime(c.start)} – {fmtTime(c.end)} · {c.phone || c.email}</span></div>
              <div className="row">
                <div className="tabs">
                  <button aria-pressed={res[c.id]?.action === 'cancel'} onClick={() => setRes((s) => ({ ...s, [c.id]: { ...s[c.id], action: 'cancel' } }))}>{t('Cancel and notify')}</button>
                  <button aria-pressed={res[c.id]?.action === 'move'} onClick={() => setRes((s) => ({ ...s, [c.id]: { ...s[c.id], action: 'move' } }))}>{t('Move')}</button>
                </div>
                {res[c.id]?.action === 'move' && (
                  <>
                    <select className="input" style={{ width: 'auto', height: 46 }} value={res[c.id].court_id} onChange={(e) => setRes((s) => ({ ...s, [c.id]: { ...s[c.id], court_id: e.target.value } }))}>
                      {club.courts.map((ct) => <option key={ct.id} value={ct.id}>{ct.name}</option>)}
                    </select>
                    <select className="input" style={{ width: 'auto', height: 46 }} value={res[c.id].start} onChange={(e) => setRes((s) => ({ ...s, [c.id]: { ...s[c.id], start: e.target.value } }))}>
                      <option value="">{t('Time…')}</option>
                      {steps(club, date).map((h) => <option key={h} value={h}>{hmLabel(h)}</option>)}
                    </select>
                  </>
                )}
              </div>
            </div>
          ))}
          <div className="row">
            <button className="btn ghost" onClick={reset}>{t('Back')}</button>
            <button className="btn primary grow" disabled={busy || otherBlocks > 0 || !moveReady} onClick={apply}>{busy ? <Spinner /> : t('Block courts')}</button>
          </div>
        </div>
      )}
    </div>
  );
}

type ReportRow = { day: string; court: string; open_minutes: number; booked_minutes: number; bookings: number; online: number; no_shows: number; booked_cents: number };

function Report({ cmd }: { cmd: Cmd | null }) {
  const { club } = useApp();
  const [from, setFrom] = useState(shift(localDate(0), -27));
  const [to, setTo] = useState(localDate(0));
  const r = useLoad(() => api.rpc<ReportRow[]>('usage_report', { p_club: club.id, p_from: from, p_to: to }), [from, to]);
  const rows = r.data ?? [];
  const sum = (k: keyof ReportRow) => rows.reduce((s, x) => s + (x[k] as number), 0);
  const occ = sum('open_minutes') ? sum('booked_minutes') / sum('open_minutes') : 0;
  const n = sum('bookings');
  const [wantCsv, setWantCsv] = useState(false);
  useEffect(() => { if (cmd?.k === 'export_usage') setWantCsv(true); }, [cmd?.n]);
  useEffect(() => { if (wantCsv && r.data) { setWantCsv(false); if (rows.length) downloadCSV(`tira_usage_${from}_${to}.csv`, rows); } }, [wantCsv, r.data]);
  const byDay = Object.values(rows.reduce<Record<string, { day: string; open: number; booked: number }>>((m, x) => {
    (m[x.day] ??= { day: x.day, open: 0, booked: 0 }); m[x.day].open += x.open_minutes; m[x.day].booked += x.booked_minutes; return m;
  }, {}));

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="toolbar">
        <div className="row">
          <input type="date" className="input" style={{ height: 42, width: 170 }} value={from} onChange={(e) => setFrom(e.target.value)} aria-label={t('From')} />
          <span className="faint">{t('to')}</span>
          <input type="date" className="input" style={{ height: 42, width: 170 }} value={to} onChange={(e) => setTo(e.target.value)} aria-label={t('To')} />
        </div>
        <button className="btn sm" style={{ height: 42 }} disabled={!rows.length} onClick={() => downloadCSV(`tira_usage_${from}_${to}.csv`, rows)}>{t('Export CSV')}</button>
      </div>
      {r.error ? <ErrorBox text={errText(r.error)} /> : r.loading && !r.data ? <Loading /> : (
        <>
          <div className="kpis">
            <div className="kpi" style={{ ['--k' as any]: 'var(--peri-deep)' }}><b>{Math.round(occ * 100)}%</b><span>{t('courts used')}</span></div>
            <div className="kpi" style={{ ['--k' as any]: 'var(--sage-deep)' }}><b>{peso(sum('booked_cents'))}</b><span>{t('booked')}</span></div>
            <div className="kpi" style={{ ['--k' as any]: 'var(--honey-deep)' }}><b>{n ? Math.round((sum('online') / n) * 100) : 0}%</b><span>{t('booked online')}</span></div>
            <div className="kpi" style={{ ['--k' as any]: 'var(--rose-deep)' }}><b>{n ? Math.round((sum('no_shows') / n) * 100) : 0}%</b><span>{t('no-shows')}</span></div>
          </div>
          <div className="card" style={{ padding: '10px 22px' }}>
            <table className="t">
              <tbody>
                {byDay.slice().reverse().map((d) => {
                  const p = d.open ? d.booked / d.open : 0;
                  return (
                    <tr key={d.day}>
                      <td style={{ whiteSpace: 'nowrap', fontWeight: 700 }}>{fmtDay(d.day + 'T12:00:00+08:00')}</td>
                      <td style={{ width: '70%' }}><div className="bar"><i style={{ width: `${Math.round(p * 100)}%` }} /></div></td>
                      <td className="num" style={{ textAlign: 'right' }}>{Math.round(p * 100)}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Promo({ onClose }: { onClose: () => void }) {
  const { club, toast, ask } = useApp();
  const n = useLoad(() => api.rpc<number>('promo_audience', { p_club: club.id }), [club.id]);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const count = n.data ?? 0;
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (await ask({ title: t('Send promo?'), body: t(count === 1 ? 'Emails {n} person.' : 'Emails {n} people.', { n: count }), ok: t('Send'), danger: false }) === null) return;
    setBusy(true);
    try { const r = await api.rpc<{ queued: number }>('queue_promo', { p_club: club.id, p_subject: subject, p_body: body }); toast(t('Queued · {n} emails', { n: r.queued })); onClose(); }
    catch (er) { toast(errText(er), 'err'); setBusy(false); }
  }
  return (
    <Sheet onClose={onClose} title={t('Promo email')}>
      <form className="stack" style={{ gap: 16 }} onSubmit={send}>
        <div className="spread"><span className="field-k">{t('Opted in')}</span><b className="num">{n.loading ? '…' : count}</b></div>
        <label className="field"><span>{t('Subject')}</span><input className="input" maxLength={120} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={t('Open play this Friday')} required /></label>
        <label className="field"><span>{t('Message')}</span><textarea className="input prose" maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} required /></label>
        <button className="btn primary lg block" disabled={busy || !count || !subject.trim() || !body.trim()}>{busy ? <Spinner /> : t('Send')}</button>
      </form>
    </Sheet>
  );
}

type LogRow = { id: number; at: string; action: string; detail: Record<string, any>; actor: string | null; actor_role: string | null; self: boolean;
  ref_code: string | null; who: string | null; court: string | null; start: string | null; end: string | null; blackout: string | null };

const ACTION: Record<string, string> = {
  hold: 'Held', confirm: 'Booked', walk_in: 'Walk-in', dp_due: 'Fee requested', dp_submitted: 'Fee sent', dp_verified: 'Fee confirmed',
  dp_rejected: 'Fee rejected', dp_refunded: 'Refunded', dp_forfeited: 'Fee kept', cancel: 'Cancelled', release: 'Hold let go',
  check_in: 'Checked in', attended: 'Played', no_show: 'No-show', auto_no_show: 'Auto no-show', released_after_no_show: 'Freed after no-show',
  move: 'Moved', blackout: 'Courts blocked', reopen: 'Court reopened', set_member: 'Membership', sign_up: 'Signed up',
  promo_on: 'Promos on', promo_off: 'Promos off', promo_sent: 'Promo emailed', auto_expired: 'Hold ran out', auto_needs_review: 'Needs review', auto_completed: 'Finished',
};
const KINDS: Record<string, string[] | null> = {
  All: null,
  Bookings: ['hold', 'confirm', 'walk_in', 'move', 'check_in', 'attended', 'auto_completed', 'auto_expired'],
  Cancels: ['cancel', 'release', 'dp_rejected', 'no_show', 'auto_no_show', 'released_after_no_show', 'auto_needs_review'],
  Fees: ['dp_due', 'dp_submitted', 'dp_verified', 'dp_rejected', 'dp_refunded', 'dp_forfeited'],
  Courts: ['blackout', 'reopen'],
  People: ['sign_up', 'set_member', 'promo_on', 'promo_off', 'promo_sent'],
};
const BAD = new Set(['cancel', 'dp_rejected', 'no_show', 'auto_no_show', 'released_after_no_show', 'dp_forfeited', 'blackout']);

function History() {
  const { club } = useApp();
  const [from, setFrom] = useState(shift(localDate(0), -6));
  const [to, setTo] = useState(localDate(0));
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('All');
  const r = useLoad(() => api.rpc<LogRow[]>('desk_log', { p_club: club.id, p_from: from, p_to: to, p_q: q || null }), [from, to, q]);
  const quiet = useCallback(() => { r.reload(true); }, [r.reload]);
  usePoll(quiet, 30000);
  const keep = KINDS[kind];
  const rows = (r.data ?? []).filter((x) => !keep || keep.includes(x.action));
  const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: club.timezone }).format(new Date(iso));
  const days = rows.reduce<Record<string, LogRow[]>>((m, x) => { (m[dayOf(x.at)] ??= []).push(x); return m; }, {});
  const by = (x: LogRow) => (!x.actor ? (x.action === 'hold' ? t('Guest') : t('System')) : x.self ? t('Player') : x.actor);
  const what = (x: LogRow) => [x.ref_code, x.who, x.court && x.start ? `${x.court} · ${fmtDay(x.start)} ${fmtTime(x.start)}` : null, x.blackout].filter(Boolean).join(' · ');
  const extra = (x: LogRow) => {
    const d = x.detail ?? {};
    return [d.reason && `"${d.reason}"`, d.ref && t('ref {ref}', { ref: d.ref }), d.subject && `"${d.subject}"`, d.count != null && t('{n} emails', { n: d.count }),
      d.from && x.action === 'move' && t('from {time}', { time: fmtTime(d.from) }), d.paid && t('paid'), d.until && t('until {date}', { date: d.until })].filter(Boolean).join(' · ');
  };
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="toolbar">
        <div className="row">
          <input type="date" className="input" style={{ height: 42, width: 170 }} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} aria-label={t('From')} />
          <span className="faint">{t('to')}</span>
          <input type="date" className="input" style={{ height: 42, width: 170 }} value={to} onChange={(e) => e.target.value && setTo(e.target.value)} aria-label={t('To')} />
        </div>
        <div className="row">
          <input className="input" style={{ height: 42, width: 220 }} placeholder={t('Search code, name, reason')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Search history')} />
          <button className="btn sm" style={{ height: 42 }} disabled={!rows.length}
            onClick={() => downloadCSV(`tira_history_${from}_${to}.csv`, rows.map((x) => ({ time: x.at, action: t(ACTION[x.action] ?? x.action), by: by(x), code: x.ref_code ?? '', who: x.who ?? '', court: x.court ?? '', start: x.start ?? '', details: extra(x) })))}>{t('Export CSV')}</button>
        </div>
      </div>
      <div className="chips" role="group" aria-label={t('Type')}>
        {Object.keys(KINDS).map((k) => <button key={k} type="button" className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>{t(k)}</button>)}
      </div>
      {r.error ? <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} /> : r.loading && !r.data ? <Loading /> : !rows.length ? <div className="card"><Empty title={t('Nothing logged')} /></div> : (
        Object.entries(days).map(([d, list]) => (
          <div key={d} className="log">
            <h3 className="log-day">{fmtDay(d + 'T12:00:00+08:00')}<span className="num faint">{list.length}</span></h3>
            {list.map((x) => (
              <div key={x.id} className={`log-row ${BAD.has(x.action) ? 'bad' : ''}`}>
                <span className="log-t num">{fmtTime(x.at)}</span>
                <span className="log-a">{t(ACTION[x.action] ?? x.action)}</span>
                <span className="log-w">{what(x) || '—'}{extra(x) && <span className="faint"> · {extra(x)}</span>}</span>
                <span className="log-by">{by(x)}</span>
              </div>
            ))}
          </div>
        ))
      )}
    </div>
  );
}
