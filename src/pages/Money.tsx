import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Cmd } from '../components/DeskSearch';
import { Empty, ErrorBox, Loading, Sheet, Spinner } from '../components/Sheet';
import { useApp } from '../ctx';
import { GrowthView } from './Growth';
import { Changes, Setup } from './MoneySetup';
import { LOCALE, t } from '../i18n';
import { downloadCSV, errText, fmtDay, fmtTime, localDate, peso, useLoad } from '../lib';

export type MoneyView = 'overview' | 'growth' | 'ledger' | 'close' | 'expenses' | 'equipment' | 'changes' | 'setup';
const VIEWS: Record<MoneyView, string> = { overview: 'Overview', growth: 'Growth', ledger: 'Ledger', close: 'Daily close', expenses: 'Expenses', equipment: 'Equipment', changes: 'Changes', setup: 'Setup' };
const CATS = ['equipment', 'repairs', 'utilities', 'staff', 'rent', 'supplies', 'marketing', 'fees', 'other'] as const;
const CAT_LABEL: Record<string, string> = { equipment: 'Equipment', repairs: 'Repairs', utilities: 'Utilities', staff: 'Staff pay', rent: 'Rent', supplies: 'Supplies',
  marketing: 'Marketing', fees: 'Bank + app fees', other: 'Other', refunds: 'Refunds' };
const METHOD: Record<string, string> = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', bank: 'Bank', card: 'Card', other: 'Other' };
const KIND: Record<string, string> = { fee: 'Reservation fee', court: 'Court fee', refund: 'Refund', expense: 'Expense', equipment: 'Equipment' };
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

type Overview = {
  totals: { in: number; out: number; net: number; refunds: number; expenses: number; equipment: number };
  prev: { in: number; out: number; net: number };
  play: { hours: number; bookings: number; open_hours: number };
  by_court: { court: string; cents: number }[];
  by_hour: { h: number; cents: number }[];
  by_weekday: { dow: number; cents: number }[];
  heat: { dow: number; h: number; cents: number }[];
  by_method: { method: string; cents: number }[];
  by_channel: { source: string; cents: number }[];
  by_day: { day: string; in: number; out: number }[];
  costs: { category: string; cents: number }[];
  top: { who: string; cents: number; visits: number }[];
  months: { m: string; in: number; out: number }[];
  years: { y: number; in: number; out: number }[];
  open: { to_collect: number; ahead: number; ahead_n: number; refunds_due: number; no_show_lost: number };
  gear: { items: number; cost: number; monthly: number };
};

const shiftDay = (d: string, n: number) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const pct = (a: number, b: number) => (b ? Math.round(((a - b) / Math.abs(b)) * 100) : null);
const hourLabel = (h: number) => fmtTime(`2026-01-01T${String(h).padStart(2, '0')}:00:00+08:00`).replace(':00', '');
const monthLabel = (m: string, long = false) => new Intl.DateTimeFormat(LOCALE, { month: long ? 'long' : 'short', year: long ? 'numeric' : undefined, timeZone: 'UTC' }).format(new Date(m + '-15T00:00:00Z'));

/** Range presets in club days. */
function presets(today: string) {
  const y = +today.slice(0, 4);
  const first = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = shiftDay(first, -1);
  return {
    today: [today, today], '7d': [shiftDay(today, -6), today], '30d': [shiftDay(today, -29), today],
    month: [first, today], last_month: [`${lastMonthEnd.slice(0, 7)}-01`, lastMonthEnd],
    year: [`${y}-01-01`, today], last_year: [`${y - 1}-01-01`, `${y - 1}-12-31`],
  } as Record<string, [string, string]>;
}
const PRESET_LABEL: Record<string, string> = { today: 'Today', '7d': '7 days', '30d': '30 days', month: 'This month', last_month: 'Last month', year: 'This year', last_year: 'Last year' };

export function Money({ view, setView, cmd }: { view: MoneyView; setView: (v: MoneyView) => void; cmd: Cmd | null }) {
  const { club } = useApp();
  const today = localDate(0, club.timezone);
  const P = presets(today);
  const [preset, setPreset] = useState('30d');
  const [range, setRange] = useState<[string, string]>(P['30d']);
  const choose = (k: string) => { setPreset(k); setRange(P[k]); };

  return (
    <div className="stack money" style={{ gap: 20 }}>
      <div className="chips" role="tablist" aria-label={t('Money')}>
        {(Object.keys(VIEWS) as MoneyView[]).map((k) => <button key={k} type="button" className="chip" aria-pressed={view === k} onClick={() => setView(k)}>{t(VIEWS[k])}</button>)}
      </div>
      {view !== 'close' && view !== 'equipment' && view !== 'setup' && (
        <div className="toolbar">
          <div className="seg" role="group" aria-label={t('Period')}>
            {Object.keys(PRESET_LABEL).map((k) => <button key={k} type="button" aria-pressed={preset === k} onClick={() => choose(k)}>{t(PRESET_LABEL[k])}</button>)}
          </div>
          <div className="row">
            <input type="date" className="input" style={{ height: 42, width: 160 }} value={range[0]} max={range[1]} onChange={(e) => { if (e.target.value) { setPreset(''); setRange([e.target.value, range[1]]); } }} aria-label={t('From')} />
            <span className="faint">{t('to')}</span>
            <input type="date" className="input" style={{ height: 42, width: 160 }} value={range[1]} min={range[0]} onChange={(e) => { if (e.target.value) { setPreset(''); setRange([range[0], e.target.value]); } }} aria-label={t('To')} />
            <ReportButtons from={range[0]} to={range[1]} />
          </div>
        </div>
      )}
      {view === 'overview' && <OverviewView from={range[0]} to={range[1]} />}
      {view === 'growth' && <GrowthView from={range[0]} to={range[1]} />}
      {view === 'ledger' && <Ledger from={range[0]} to={range[1]} />}
      {view === 'close' && <DailyClose />}
      {view === 'expenses' && <Expenses from={range[0]} to={range[1]} cmd={cmd} />}
      {view === 'equipment' && <Equipment cmd={cmd} />}
      {view === 'changes' && <Changes from={range[0]} to={range[1]} />}
      {view === 'setup' && <Setup from={range[0]} to={range[1]} />}
    </div>
  );
}

function ReportButtons({ from, to }: { from: string; to: string }) {
  const { club, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const excel = async () => {
    setBusy(true);
    try { await (await import('../report')).downloadReport(club, from, to); } catch (e) { toast(errText(e), 'err'); } finally { setBusy(false); }
  };
  return (
    <>
      <button className="btn sm" style={{ height: 42 }} disabled={busy} onClick={excel}>{busy ? <Spinner /> : t('Export Excel')}</button>
      <button className="btn sm ghost no-print" style={{ height: 42 }} onClick={() => window.print()}>{t('Print / PDF')}</button>
    </>
  );
}

// ───────────── overview ─────────────

function Delta({ now, prev, invert = false }: { now: number; prev: number; invert?: boolean }) {
  const d = pct(now, prev);
  if (d === null) return null;
  const good = invert ? d <= 0 : d >= 0;
  return <em className={`delta ${good ? 'up' : 'down'}`} title={t('vs the period before: {amount}', { amount: peso(prev) })}>{d >= 0 ? '▲' : '▼'} {Math.abs(d)}%</em>;
}

function OverviewView({ from, to }: { from: string; to: string }) {
  const { club } = useApp();
  const r = useLoad(() => api.rpc<Overview>('finance_overview', { p_club: club.id, p_from: from, p_to: to }), [from, to]);
  if (r.error) return <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} />;
  if (!r.data) return <Loading />;
  const o = r.data;
  const courtIn = o.by_court.reduce((s, x) => s + x.cents, 0);
  const margin = o.totals.in ? Math.round((o.totals.net / o.totals.in) * 100) : 0;
  const perHour = o.play.hours ? Math.round(courtIn / o.play.hours) : 0;
  const used = o.play.open_hours ? Math.round((o.play.hours / o.play.open_hours) * 100) : 0;
  const bestDay = [...o.by_weekday].sort((a, b) => b.cents - a.cents)[0];
  const bestHour = [...o.by_hour].sort((a, b) => b.cents - a.cents)[0];
  const wearPerHour = o.play.hours && o.gear.monthly ? Math.round(o.gear.monthly / Math.max(1, o.play.hours * (30 / Math.max(1, daysBetween(from, to))))) : 0;
  const monthsIn = o.months.filter((m) => m.in || m.out);
  const bestMonth = [...o.months].sort((a, b) => b.in - a.in)[0];

  return (
    <div className="stack" style={{ gap: 26 }}>
      <div className="kpis money-kpis">
        <div className="kpi"><b>{peso(o.totals.in)}</b><span>{t('money in')}<Delta now={o.totals.in} prev={o.prev.in} /></span></div>
        <div className="kpi"><b>{peso(o.totals.out)}</b><span>{t('money out')}<Delta now={o.totals.out} prev={o.prev.out} invert /></span></div>
        <div className="kpi"><b className={o.totals.net < 0 ? 'neg' : ''}>{peso(o.totals.net)}</b><span>{t('net')}<Delta now={o.totals.net} prev={o.prev.net} /></span></div>
        <div className="kpi"><b>{margin}%</b><span>{t('margin')}</span></div>
      </div>
      <div className="kpis money-kpis">
        <div className="kpi"><b>{peso(perHour)}</b><span>{t('per court-hour')}</span></div>
        <div className="kpi"><b>{used}%</b><span>{t('courts used')}</span></div>
        <div className="kpi"><b>{peso(o.open.to_collect)}</b><span>{t('to collect')}</span></div>
        <div className="kpi"><b>{peso(o.open.ahead)}</b><span>{t('booked ahead')}</span></div>
      </div>

      <Panel title={o.by_day.length ? t('Cash flow') : t('Cash flow by month')}>
        <FlowChart rows={o.by_day.length ? o.by_day.map((d) => ({ k: d.day, label: fmtDay(d.day + 'T12:00:00+08:00'), in: d.in, out: d.out }))
          : o.months.map((m) => ({ k: m.m, label: monthLabel(m.m, true), in: m.in, out: m.out }))} />
      </Panel>

      <div className="money-grid">
        <Panel title={t('By court')}><Bars rows={o.by_court.map((x) => ({ label: x.court, cents: x.cents }))} /></Panel>
        <Panel title={t('By payment')}><Bars rows={o.by_method.map((x) => ({ label: t(METHOD[x.method] ?? x.method), cents: x.cents }))} /></Panel>
        <Panel title={t('By channel')}><Bars rows={o.by_channel.map((x) => ({ label: x.source === 'desk' ? t('Walk-in + phone') : t('Online'), cents: x.cents }))} /></Panel>
      </div>

      <Panel title={t('Busiest times')} aside={bestDay && bestHour ? <span className="money-best">{t(DOW[bestDay.dow])} · {hourLabel(bestHour.h)}</span> : null}>
        <Heat heat={o.heat} hours={club.hours} />
      </Panel>

      <div className="money-grid two">
        <Panel title={t('By weekday')}><Bars rows={[1, 2, 3, 4, 5, 6, 0].map((d) => ({ label: t(DOW[d]), cents: o.by_weekday.find((x) => x.dow === d)?.cents ?? 0 }))} keepOrder /></Panel>
        <Panel title={t('By hour')}><Bars rows={o.by_hour.map((x) => ({ label: hourLabel(x.h), cents: x.cents }))} keepOrder /></Panel>
      </div>

      <Panel title={t('Last 24 months')} aside={bestMonth?.in ? <span className="money-best">{t('Best')} · {monthLabel(bestMonth.m, true)}</span> : null}>
        {monthsIn.length ? <Columns rows={o.months.map((m) => ({ label: monthLabel(m.m), title: monthLabel(m.m, true), cents: m.in, out: m.out }))} /> : <Empty title={t('No money yet')} />}
      </Panel>

      <div className="money-grid two">
        <Panel title={t('Years')}>
          {o.years.length ? (
            <table className="t money-t"><thead><tr><th>{t('Year')}</th><th>{t('In')}</th><th>{t('Out')}</th><th>{t('Net')}</th></tr></thead>
              <tbody>{o.years.slice().reverse().map((y) => <tr key={y.y}><td className="num">{y.y}</td><td className="num">{peso(y.in)}</td><td className="num">{peso(y.out)}</td><td className={`num ${y.in - y.out < 0 ? 'neg' : ''}`}>{peso(y.in - y.out)}</td></tr>)}</tbody></table>
          ) : <Empty title={t('No money yet')} />}
        </Panel>
        <Panel title={t('Where money went')}>
          {o.costs.length ? <Bars rows={o.costs.map((x) => ({ label: t(CAT_LABEL[x.category] ?? x.category), cents: x.cents }))} out /> : <Empty title={t('No costs logged')} />}
        </Panel>
      </div>

      <div className="money-grid two">
        <Panel title={t('Watch')}>
          <dl className="money-dl">
            <div><dt>{t('Lost to no-shows')}</dt><dd className="num">{peso(o.open.no_show_lost)}</dd></div>
            <div><dt>{t('Refunds to send')}</dt><dd className="num">{peso(o.open.refunds_due)}</dd></div>
            <div><dt>{t('Refunds sent')}</dt><dd className="num">{peso(o.totals.refunds)}</dd></div>
            <div><dt>{t('Games ahead')}</dt><dd className="num">{o.open.ahead_n}</dd></div>
            <div><dt>{t('Gear in use')}</dt><dd className="num">{o.gear.items} · {peso(o.gear.cost)}</dd></div>
            <div><dt>{t('Gear wear / month')}</dt><dd className="num">{peso(o.gear.monthly)}</dd></div>
            {wearPerHour > 0 && <div><dt>{t('Gear wear / court-hour')}</dt><dd className="num">{peso(wearPerHour)}</dd></div>}
          </dl>
        </Panel>
        <Panel title={t('Top players')}>
          {o.top.length ? (
            <table className="t money-t"><tbody>{o.top.map((x) => <tr key={x.who}><td>{x.who === 'Walk-in' ? t('Walk-in') : x.who}</td><td className="num faint">{t(x.visits === 1 ? '{n} game' : '{n} games', { n: x.visits })}</td><td className="num">{peso(x.cents)}</td></tr>)}</tbody></table>
          ) : <Empty title={t('No money yet')} />}
        </Panel>
      </div>
    </div>
  );
}
const daysBetween = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400e3) + 1;

function Panel({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return <section className="card money-panel"><div className="spread"><h3>{title}</h3>{aside}</div>{children}</section>;
}

/** Horizontal bars, one series (money in, or out with `out`). */
function Bars({ rows, keepOrder, out }: { rows: { label: string; cents: number }[]; keepOrder?: boolean; out?: boolean }) {
  const list = keepOrder ? rows : [...rows].sort((a, b) => b.cents - a.cents);
  const max = Math.max(1, ...list.map((r) => r.cents));
  const total = list.reduce((s, r) => s + r.cents, 0);
  if (!total) return <Empty title={t('Nothing yet')} />;
  return (
    <div className="hbars">
      {list.map((r) => (
        <div key={r.label} className="hbar" title={`${r.label} · ${peso(r.cents)} · ${Math.round((r.cents / total) * 100)}%`}>
          <span className="hbar-l">{r.label}</span>
          <span className="hbar-track"><i className={out ? 'out' : ''} style={{ width: `${(r.cents / max) * 100}%` }} /></span>
          <span className="hbar-v num">{peso(r.cents)}</span>
        </div>
      ))}
    </div>
  );
}

/** Money in vs out per day / month: paired columns from one baseline, with a hover readout. */
function FlowChart({ rows }: { rows: { k: string; label: string; in: number; out: number }[] }) {
  const [hov, setHov] = useState<number | null>(null);
  const max = Math.max(1, ...rows.map((r) => Math.max(r.in, r.out)));
  const tin = rows.reduce((s, r) => s + r.in, 0), tout = rows.reduce((s, r) => s + r.out, 0);
  if (!tin && !tout) return <Empty title={t('No money in this period')} />;
  const h = hov !== null ? rows[hov] : null;
  return (
    <div className="flow">
      <div className="flow-legend">
        <span><i className="sw in" />{t('In')} <b className="num">{peso(h ? h.in : tin)}</b></span>
        <span><i className="sw out" />{t('Out')} <b className="num">{peso(h ? h.out : tout)}</b></span>
        <span className="faint">{h ? h.label : ''}</span>
      </div>
      <div className="flow-plot" style={{ ['--n' as any]: rows.length }} onMouseLeave={() => setHov(null)}>
        <span className="flow-max num">{peso(max)}</span>
        {rows.map((r, i) => (
          <div key={r.k} className={`flow-col ${hov === i ? 'on' : ''}`} onMouseEnter={() => setHov(i)} onClick={() => setHov(i)} title={`${r.label} · ${t('In')} ${peso(r.in)} · ${t('Out')} ${peso(r.out)}`}>
            <i className="in" style={{ height: `${(r.in / max) * 100}%` }} />
            <i className="out" style={{ height: `${(r.out / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="flow-axis"><span>{rows[0]?.label}</span><span>{rows[rows.length - 1]?.label}</span></div>
    </div>
  );
}

/** 24 months: money-in columns, with money out as a thin line marker. */
function Columns({ rows }: { rows: { label: string; title: string; cents: number; out: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => Math.max(r.cents, r.out)));
  return (
    <div className="cols">
      {rows.map((r, i) => (
        <div key={i} className="col" title={`${r.title} · ${t('In')} ${peso(r.cents)} · ${t('Out')} ${peso(r.out)}`}>
          <span className="col-track"><i style={{ height: `${(r.cents / max) * 100}%` }} />{r.out > 0 && <b style={{ bottom: `${(r.out / max) * 100}%` }} />}</span>
          <small>{i % 3 === 0 || rows.length <= 12 ? r.label : ''}</small>
        </div>
      ))}
    </div>
  );
}

/** Weekday × hour, money in. One hue: stronger = more. */
function Heat({ heat, hours }: { heat: Overview['heat']; hours?: { weekday: number; opens: string; closes: string }[] }) {
  const open = Math.min(...(hours?.length ? hours.map((x) => +x.opens.slice(0, 2)) : [10]));
  const close = Math.max(...(hours?.length ? hours.map((x) => +x.closes.slice(0, 2)) : [21]));
  const hs = Array.from({ length: Math.max(1, close - open) }, (_, i) => open + i);
  const max = Math.max(1, ...heat.map((x) => x.cents));
  const v = (d: number, h: number) => heat.find((x) => x.dow === d && x.h === h)?.cents ?? 0;
  return (
    <div className="heat-wrap">
      <div className="heat" style={{ ['--h' as any]: hs.length }}>
        <span />
        {hs.map((h) => <span key={h} className="heat-h">{hourLabel(h)}</span>)}
        {[1, 2, 3, 4, 5, 6, 0].map((d) => (
          <div key={d} className="heat-row">
            <span className="heat-d">{t(DOW[d])}</span>
            {hs.map((h) => { const c = v(d, h); return <i key={h} style={{ ['--a' as any]: c ? 0.12 + 0.88 * (c / max) : 0 }} title={`${t(DOW[d])} ${hourLabel(h)} · ${peso(c)}`} />; })}
          </div>
        ))}
      </div>
    </div>
  );
}

// ───────────── ledger ─────────────

type Row = { at: string; kind: string; cents: number; method: string; court: string | null; ref_code: string | null; who: string | null; label: string };

function Ledger({ from, to }: { from: string; to: string }) {
  const { club } = useApp();
  const r = useLoad(() => api.rpc<Row[]>('money_ledger', { p_club: club.id, p_from: from, p_to: to }), [from, to]);
  const [f, setF] = useState('all');
  const FILTERS: Record<string, (x: Row) => boolean> = {
    all: () => true, in: (x) => x.cents > 0, out: (x) => x.cents < 0, cash: (x) => x.method === 'cash', gcash: (x) => x.method === 'gcash' || x.method === 'maya',
    refund: (x) => x.kind === 'refund',
  };
  const FL: Record<string, string> = { all: 'All', in: 'In', out: 'Out', cash: 'Cash', gcash: 'GCash + Maya', refund: 'Refunds' };
  const rows = (r.data ?? []).filter(FILTERS[f]);
  const sum = rows.reduce((s, x) => s + x.cents, 0);
  const desc = (x: Row) => x.kind === 'equipment' ? [x.label, x.court].filter(Boolean).join(' · ')
    : x.kind === 'expense' ? [t(CAT_LABEL[x.label.split(':')[0]] ?? x.label.split(':')[0]), x.label.split(': ').slice(1).join(': '), x.court].filter(Boolean).join(' · ')
    : [x.ref_code, x.who, x.court].filter(Boolean).join(' · ');
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="toolbar">
        <div className="chips">{Object.keys(FL).map((k) => <button key={k} type="button" className="chip" aria-pressed={f === k} onClick={() => setF(k)}>{t(FL[k])}</button>)}</div>
        <div className="row"><b className={`num ${sum < 0 ? 'neg' : ''}`}>{peso(sum)}</b>
          <button className="btn sm" style={{ height: 42 }} disabled={!rows.length}
            onClick={() => downloadCSV(`tira_money_${from}_${to}.csv`, rows.map((x) => ({ time: x.at, type: t(KIND[x.kind]), amount: (x.cents / 100).toFixed(2), method: t(METHOD[x.method] ?? x.method), detail: desc(x) })))}>{t('Export CSV')}</button></div>
      </div>
      {r.error ? <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} /> : !r.data ? <Loading /> : !rows.length ? <div className="card"><Empty title={t('Nothing in this period')} /></div> : (
        <div className="card" style={{ padding: '6px 18px' }}>
          <table className="t money-t ledger">
            <tbody>
              {rows.map((x, i) => (
                <tr key={i}>
                  <td className="num faint" style={{ whiteSpace: 'nowrap' }}>{fmtDay(x.at)}{x.kind !== 'expense' && x.kind !== 'equipment' ? ` ${fmtTime(x.at)}` : ''}</td>
                  <td style={{ fontWeight: 700 }}>{t(KIND[x.kind])}</td>
                  <td className="ledger-d">{desc(x)}</td>
                  <td className="faint">{t(METHOD[x.method] ?? x.method)}</td>
                  <td className={`num ${x.cents < 0 ? 'neg' : 'pos'}`} style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{x.cents > 0 ? '+' : '−'}{peso(Math.abs(x.cents))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ───────────── daily close ─────────────

type Close = { day: string; by_method: { method: string; in: number; out: number }[]; expected_cash: number; unpaid: number;
  close: { counted: number; expected: number; note: string; at: string } | null; recent: { day: string; counted: number; expected: number }[] };

function DailyClose() {
  const { club, toast } = useApp();
  const [day, setDay] = useState(localDate(0, club.timezone));
  const r = useLoad(() => api.rpc<Close>('daily_close_report', { p_club: club.id, p_day: day }), [day]);
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setCounted(r.data?.close ? String(r.data.close.counted / 100) : ''); setNote(r.data?.close?.note ?? ''); }, [r.data]);
  const c = r.data;
  const cents = Math.round((parseFloat(counted.replace(/[^\d.]/g, '')) || 0) * 100);
  const diff = c ? cents - c.expected_cash : 0;
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="toolbar">
        <div className="datenav">
          <button className="btn icon" onClick={() => setDay(shiftDay(day, -1))} aria-label={t('Previous day')}>‹</button>
          <b>{fmtDay(day + 'T12:00:00+08:00')}</b>
          <button className="btn icon" onClick={() => setDay(shiftDay(day, 1))} aria-label={t('Next day')} disabled={day >= localDate(0, club.timezone)}>›</button>
        </div>
      </div>
      {r.error ? <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} /> : !c ? <Loading /> : (
        <div className="money-grid two">
          <Panel title={t('Taken today')}>
            {c.by_method.length ? (
              <table className="t money-t"><thead><tr><th /><th>{t('In')}</th><th>{t('Out')}</th></tr></thead>
                <tbody>{c.by_method.map((m) => <tr key={m.method}><td style={{ fontWeight: 700 }}>{t(METHOD[m.method] ?? m.method)}</td><td className="num">{peso(m.in)}</td><td className="num">{peso(m.out)}</td></tr>)}</tbody></table>
            ) : <Empty title={t('Nothing taken')} />}
            {c.unpaid > 0 && <div className="note warn"><span>{t(c.unpaid === 1 ? '{n} game played, not paid yet' : '{n} games played, not paid yet', { n: c.unpaid })}</span></div>}
          </Panel>
          <Panel title={t('Count the drawer')}>
            <form className="stack" style={{ gap: 14 }} onSubmit={async (e) => {
              e.preventDefault(); setBusy(true);
              try { await api.rpc('record_daily_close', { p_club: club.id, p_day: day, p_counted_cents: cents, p_note: note }); toast(t('Day closed')); r.reload(true); }
              catch (er) { toast(errText(er), 'err'); } finally { setBusy(false); }
            }}>
              <div className="spread"><span className="field-k">{t('Expected cash')}</span><b className="num">{peso(c.expected_cash)}</b></div>
              <label className="field"><span>{t('Counted cash')}</span><input className="input num" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} placeholder="0" /></label>
              {counted !== '' && <div className={`note ${diff === 0 ? 'ok' : 'warn'}`}><span>{diff === 0 ? t('Matches') : diff > 0 ? t('{amount} over', { amount: peso(diff) }) : t('{amount} short', { amount: peso(-diff) })}</span></div>}
              <label className="field"><span>{t('Note')}</span><input className="input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></label>
              <button className="btn primary lg block" disabled={busy || counted === ''}>{busy ? <Spinner /> : c.close ? t('Update close') : t('Close the day')}</button>
            </form>
          </Panel>
          {c.recent.length > 0 && (
            <Panel title={t('Past closes')}>
              <table className="t money-t"><tbody>{c.recent.map((x) => { const d = x.counted - x.expected; return (
                <tr key={x.day}><td>{fmtDay(x.day + 'T12:00:00+08:00')}</td><td className="num">{peso(x.counted)}</td>
                  <td className={`num ${d < 0 ? 'neg' : ''}`} style={{ textAlign: 'right' }}>{d === 0 ? '✓' : `${d > 0 ? '+' : '−'}${peso(Math.abs(d))}`}</td></tr>); })}</tbody></table>
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}

// ───────────── expenses ─────────────

type Exp = { id: string; spent_on: string; category: string; label: string; amount_cents: number; method: string; court: string | null };

function Expenses({ from, to, cmd }: { from: string; to: string; cmd: Cmd | null }) {
  const { club, toast, ask } = useApp();
  const r = useLoad(() => api.rpc<Exp[]>('list_expenses', { p_club: club.id, p_from: from, p_to: to }), [from, to]);
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (cmd?.k === 'add_expense') setAdding(true); }, [cmd?.n]);
  const rows = r.data ?? [];
  const total = rows.reduce((s, x) => s + x.amount_cents, 0);
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="toolbar">
        <b className="num">{t('{amount} spent', { amount: peso(total) })}</b>
        <div className="row">
          <button className="btn sm" style={{ height: 42 }} disabled={!rows.length} onClick={() => downloadCSV(`tira_expenses_${from}_${to}.csv`, rows.map((x) => ({ date: x.spent_on, category: t(CAT_LABEL[x.category]), item: x.label, amount: (x.amount_cents / 100).toFixed(2), method: t(METHOD[x.method]), court: x.court ?? '' })))}>{t('Export CSV')}</button>
          <button className="btn primary" style={{ height: 42 }} onClick={() => setAdding(true)}>{t('+ Expense')}</button>
        </div>
      </div>
      {r.error ? <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} /> : !r.data ? <Loading /> : !rows.length ? <div className="card"><Empty title={t('No expenses in this period')} /></div> : (
        <div className="card" style={{ padding: '6px 18px' }}>
          <table className="t money-t">
            <tbody>{rows.map((x) => (
              <tr key={x.id}>
                <td className="num faint" style={{ whiteSpace: 'nowrap' }}>{fmtDay(x.spent_on + 'T12:00:00+08:00')}</td>
                <td style={{ fontWeight: 700 }}>{t(CAT_LABEL[x.category])}</td>
                <td>{[x.label, x.court].filter(Boolean).join(' · ')}</td>
                <td className="faint">{t(METHOD[x.method])}</td>
                <td className="num" style={{ textAlign: 'right' }}>{peso(x.amount_cents)}</td>
                <td style={{ width: 1 }}><button className="btn sm ghost" aria-label={t('Delete')} onClick={async () => {
                  if (await ask({ title: t('Delete this expense?'), body: `${t(CAT_LABEL[x.category])} · ${peso(x.amount_cents)}`, ok: t('Delete') }) === null) return;
                  try { await api.rpc('delete_expense', { p_id: x.id }); toast(t('Deleted')); r.reload(true); } catch (e) { toast(errText(e), 'err'); }
                }}>✕</button></td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
      {adding && <AddExpense onClose={() => setAdding(false)} onDone={() => { setAdding(false); r.reload(true); }} />}
    </div>
  );
}

function AddExpense({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { club, toast } = useApp();
  const [cat, setCat] = useState<string>('supplies');
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [on, setOn] = useState(localDate(0, club.timezone));
  const [method, setMethod] = useState('cash');
  const [court, setCourt] = useState('');
  const [busy, setBusy] = useState(false);
  const cents = Math.round((parseFloat(amount.replace(/[^\d.]/g, '')) || 0) * 100);
  return (
    <Sheet onClose={onClose} title={t('Add expense')}>
      <form className="stack" style={{ gap: 16 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true);
        try { await api.rpc('save_expense', { p_club: club.id, p_spent_on: on, p_category: cat, p_label: label, p_amount_cents: cents, p_method: method, p_court: court || null }); toast(t('Expense saved')); onDone(); }
        catch (er) { toast(errText(er), 'err'); setBusy(false); }
      }}>
        <div className="chips" role="radiogroup" aria-label={t('Category')}>
          {CATS.map((c) => <button key={c} type="button" className="chip" aria-pressed={cat === c} onClick={() => setCat(c)}>{t(CAT_LABEL[c])}</button>)}
        </div>
        <div className="row" style={{ gap: 12 }}>
          <label className="field grow"><span>{t('Amount')}</span><input className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="₱0" autoFocus /></label>
          <label className="field grow"><span>{t('Date')}</span><input className="input" type="date" value={on} onChange={(e) => e.target.value && setOn(e.target.value)} /></label>
        </div>
        <label className="field"><span>{t('What for')}</span><input className="input" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('Balls, Meralco bill…')} /></label>
        <div className="row" style={{ gap: 12 }}>
          <label className="field grow"><span>{t('Paid by')}</span><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>{Object.keys(METHOD).map((m) => <option key={m} value={m}>{t(METHOD[m])}</option>)}</select></label>
          <label className="field grow"><span>{t('Court')}</span><select className="input" value={court} onChange={(e) => setCourt(e.target.value)}><option value="">{t('Whole club')}</option>{club.courts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        </div>
        <button className="btn primary lg block" disabled={busy || cents <= 0}>{busy ? <Spinner /> : t('Save · {amount}', { amount: peso(cents) })}</button>
      </form>
    </Sheet>
  );
}

// ───────────── equipment (costing) ─────────────

type Gear = { id: string; name: string; qty: number; cost_cents: number; bought_on: string; life_months: number; court: string | null; court_id: string | null;
  retired_on: string | null; monthly_cents: number; used_pct: number; replace_on: string };

function Equipment({ cmd }: { cmd: Cmd | null }) {
  const { club, toast, ask } = useApp();
  const r = useLoad(() => api.rpc<Gear[]>('list_equipment', { p_club: club.id }), [club.id]);
  const [edit, setEdit] = useState<Gear | 'new' | null>(null);
  useEffect(() => { if (cmd?.k === 'add_gear') setEdit('new'); }, [cmd?.n]);
  const live = (r.data ?? []).filter((g) => !g.retired_on);
  const cost = live.reduce((s, g) => s + g.cost_cents, 0);
  const monthly = live.filter((g) => g.used_pct < 100).reduce((s, g) => s + g.monthly_cents, 0);
  const hourly = club.price_per_hour_cents ? Math.ceil(monthly / club.price_per_hour_cents) : 0;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="kpis">
        <div className="kpi"><b>{live.length}</b><span>{t('items')}</span></div>
        <div className="kpi"><b>{peso(cost)}</b><span>{t('spent on gear')}</span></div>
        <div className="kpi"><b>{peso(monthly)}</b><span>{t('wear / month')}</span></div>
        <div className="kpi"><b>{hourly}</b><span>{t('court-hours to cover it')}</span></div>
      </div>
      <div className="toolbar"><span /><button className="btn primary" style={{ height: 42 }} onClick={() => setEdit('new')}>{t('+ Equipment')}</button></div>
      {r.error ? <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} /> : !r.data ? <Loading /> : !r.data.length ? <div className="card"><Empty title={t('No equipment yet')}>{t('Nets, paddles, balls, lights.')}</Empty></div> : (
        <div className="list">
          {r.data.map((g) => (
            <div key={g.id} className={`person gear ${g.retired_on ? 'retired' : ''}`}>
              <div className="avatar">{g.qty > 1 ? `×${g.qty}` : g.name[0]?.toUpperCase()}</div>
              <div className="stack" style={{ gap: 6 }}>
                <div className="row" style={{ gap: 8 }}><span style={{ fontFamily: 'var(--display)', fontWeight: 750 }}>{g.name}</span>
                  {g.court && <span className="tag">{g.court}</span>}
                  {g.retired_on ? <span className="tag">{t('Retired')}</span> : g.used_pct >= 100 ? <span className="tag rose">{t('Due to replace')}</span> : null}
                </div>
                <div className="small muted num">{peso(g.cost_cents)} · {fmtDay(g.bought_on + 'T12:00:00+08:00')} · {t('{amount}/month', { amount: peso(g.monthly_cents) })}</div>
                {!g.retired_on && <div className="wear" title={t('Replace by {date}', { date: fmtDay(g.replace_on + 'T12:00:00+08:00') })}><i style={{ width: `${Math.max(0, Math.min(100, g.used_pct))}%` }} /></div>}
              </div>
              <div className="row actions">
                <button className="btn sm" onClick={() => setEdit(g)}>{t('Edit')}</button>
                <button className="btn sm ghost" aria-label={t('Delete')} onClick={async () => {
                  if (await ask({ title: t('Delete {name}?', { name: g.name }), body: t('Use Retired to keep its cost in the books.'), ok: t('Delete') }) === null) return;
                  try { await api.rpc('delete_equipment', { p_id: g.id }); toast(t('Deleted')); r.reload(true); } catch (e) { toast(errText(e), 'err'); }
                }}>✕</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {edit && <GearSheet g={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); r.reload(true); }} />}
    </div>
  );
}

const LIFE = [3, 6, 12, 24, 36, 60];

function GearSheet({ g, onClose, onDone }: { g: Gear | null; onClose: () => void; onDone: () => void }) {
  const { club, toast } = useApp();
  const [name, setName] = useState(g?.name ?? '');
  const [qty, setQty] = useState(String(g?.qty ?? 1));
  const [cost, setCost] = useState(g ? String(g.cost_cents / 100) : '');
  const [on, setOn] = useState(g?.bought_on ?? localDate(0, club.timezone));
  const [life, setLife] = useState(g?.life_months ?? 12);
  const [court, setCourt] = useState(g?.court_id ?? '');
  const [retired, setRetired] = useState(!!g?.retired_on);
  const [busy, setBusy] = useState(false);
  const cents = Math.round((parseFloat(cost.replace(/[^\d.]/g, '')) || 0) * 100);
  return (
    <Sheet onClose={onClose} title={g ? t('Edit equipment') : t('Add equipment')}>
      <form className="stack" style={{ gap: 16 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true);
        try {
          await api.rpc('save_equipment', { p_club: club.id, p_id: g?.id ?? null, p_name: name, p_qty: Math.max(1, parseInt(qty) || 1), p_cost_cents: cents,
            p_bought_on: on, p_life_months: life, p_court: court || null, p_retired_on: retired ? (g?.retired_on ?? localDate(0, club.timezone)) : null });
          toast(t('Saved')); onDone();
        } catch (er) { toast(errText(er), 'err'); setBusy(false); }
      }}>
        <label className="field"><span>{t('Item')}</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('Net, paddles, ball machine…')} autoFocus required /></label>
        <div className="row" style={{ gap: 12 }}>
          <label className="field" style={{ width: 90 }}><span>{t('Qty')}</span><input className="input num" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
          <label className="field grow"><span>{t('Total cost')}</span><input className="input num" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="₱0" /></label>
          <label className="field grow"><span>{t('Bought')}</span><input className="input" type="date" value={on} onChange={(e) => e.target.value && setOn(e.target.value)} /></label>
        </div>
        <div className="field"><span>{t('Lasts about')}</span>
          <div className="chips">{LIFE.map((m) => <button key={m} type="button" className="chip" aria-pressed={life === m} onClick={() => setLife(m)}>{m < 12 ? t('{n} months', { n: m }) : t(m === 12 ? '{n} year' : '{n} years', { n: m / 12 })}</button>)}</div>
        </div>
        <label className="field"><span>{t('Court')}</span><select className="input" value={court} onChange={(e) => setCourt(e.target.value)}><option value="">{t('Whole club')}</option>{club.courts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        {g && <label className="check"><input type="checkbox" checked={retired} onChange={(e) => setRetired(e.target.checked)} /><span>{t('Retired')}</span></label>}
        <div className="spread"><span className="field-k">{t('Wear / month')}</span><b className="num">{peso(Math.round(cents / life))}</b></div>
        <button className="btn primary lg block" disabled={busy || !name.trim()}>{busy ? <Spinner /> : t('Save')}</button>
      </form>
    </Sheet>
  );
}
