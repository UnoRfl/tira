import { useState } from 'react';
import { api } from '../api';
import { Empty, ErrorBox, Loading, Sheet, Spinner } from '../components/Sheet';
import { useApp } from '../ctx';
import { t } from '../i18n';
import { downloadCSV, errText, fmtDay, fmtTime, peso, useLoad } from '../lib';
import { toCents, type Catalog, type Pkg, type Product } from './Shop';

type Change = { id: string; at: string; action: string; detail: Record<string, any> | null; actor: string; ref_code: string | null; who: string | null };

const ACTION: Record<string, string> = {
  check_in: 'Court paid', sale: 'Sale', sale_voided: 'Sale voided', expense: 'Expense', expense_deleted: 'Expense deleted',
  equipment: 'Equipment', equipment_deleted: 'Equipment deleted', till_close: 'Daily close', shift_open: 'Shift started', shift_close: 'Shift closed',
  dp_verified: 'Fee approved', dp_rejected: 'Fee rejected', dp_refunded: 'Fee refunded', dp_settled: 'Fee settled',
  product: 'Item price set', package: 'Package price set', discount: 'Discount code saved', code_applied: 'Code used', membership_price: 'Membership price set',
  staff_role: 'Staff access changed', report_emails: 'Report emails changed', alert: 'Alert', merge: 'People merged',
};
const PAY: Record<string, string> = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', bank: 'Bank', card: 'Card', other: 'Other', package: 'Package' };

function describe(c: Change): { what: string; cents: number | null; neg?: boolean } {
  const d = c.detail ?? {};
  const pay = d.method ? t(PAY[d.method] ?? d.method) : '';
  switch (c.action) {
    case 'check_in': return { what: [c.ref_code, c.who, pay].filter(Boolean).join(' · '), cents: null };
    case 'sale': return { what: [d.label, d.qty > 1 && d.kind !== 'membership' ? `×${d.qty}` : '', pay].filter(Boolean).join(' · '), cents: d.cents };
    case 'sale_voided': return { what: [d.label, d.reason].filter(Boolean).join(' · '), cents: d.cents, neg: true };
    case 'expense': case 'expense_deleted': return { what: d.label || d.category || '', cents: d.cents, neg: c.action === 'expense' };
    case 'equipment': case 'equipment_deleted': return { what: d.name ?? '', cents: d.cents, neg: c.action === 'equipment' };
    case 'till_close': case 'shift_close': {
      const diff = (d.counted ?? 0) - (d.expected ?? 0);
      return { what: t('counted {a} · expected {b}', { a: peso(d.counted ?? 0), b: peso(d.expected ?? 0) }) + (diff ? ` · ${diff < 0 ? t('short') : t('over')} ${peso(Math.abs(diff))}` : ''), cents: null, neg: diff < 0 };
    }
    case 'shift_open': return { what: t('opening cash {a}', { a: peso(d.opening ?? 0) }), cents: null };
    case 'product': case 'package': return { what: d.name ?? '', cents: d.cents };
    case 'membership_price': return { what: t('per month'), cents: d.cents };
    case 'discount': return { what: `${d.code} · ${d.kind === 'percent' ? `${d.value}%` : peso((d.value ?? 0))}`, cents: null };
    case 'code_applied': return { what: [d.code, c.ref_code].filter(Boolean).join(' · '), cents: d.off, neg: true };
    case 'staff_role': return { what: `${d.email} → ${t(d.role === 'owner' ? 'Owner' : d.role === 'staff' ? 'Desk' : 'No access')}${d.pending ? ` (${t('on first sign-in')})` : ''}`, cents: null };
    case 'report_emails': return { what: (d.emails ?? []).join(', ') || '—', cents: null };
    case 'merge': return { what: d.from ?? '', cents: null };
    case 'alert': return { what: d.title ?? '', cents: null, neg: true };
    default: return { what: [c.ref_code, c.who].filter(Boolean).join(' · '), cents: null };
  }
}

/** Who changed what with money, newest first. */
export function Changes({ from, to }: { from: string; to: string }) {
  const { club } = useApp();
  const r = useLoad(() => api.rpc<Change[]>('money_changes', { p_club: club.id, p_from: from, p_to: to }), [from, to]);
  const [who, setWho] = useState('');
  const rows = (r.data ?? []).filter((c) => !who || c.actor === who);
  const people = [...new Set((r.data ?? []).map((c) => c.actor))];
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="toolbar">
        <select className="input" style={{ height: 42, width: 'auto' }} value={who} onChange={(e) => setWho(e.target.value)} aria-label={t('Who')}>
          <option value="">{t('Everyone')}</option>{people.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <button className="btn sm" style={{ height: 42 }} disabled={!rows.length} onClick={() => downloadCSV(`tira_changes_${from}_${to}.csv`, rows.map((c) => {
          const d = describe(c); return { when: c.at, who: c.actor, what: t(ACTION[c.action] ?? c.action), detail: d.what, amount: d.cents == null ? '' : ((d.neg ? -1 : 1) * d.cents / 100).toFixed(2) };
        }))}>{t('Export CSV')}</button>
      </div>
      {r.error ? <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} /> : !r.data ? <Loading /> : !rows.length ? <div className="card"><Empty title={t('No changes in this period')} /></div> : (
        <div className="card" style={{ padding: '6px 18px' }}>
          <table className="t money-t"><tbody>{rows.map((c) => { const d = describe(c); return (
            <tr key={c.id}>
              <td className="num faint" style={{ whiteSpace: 'nowrap' }}>{fmtDay(c.at)} {fmtTime(c.at)}</td>
              <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{t(ACTION[c.action] ?? c.action)}</td>
              <td>{d.what}</td>
              <td className="faint" style={{ whiteSpace: 'nowrap' }}>{c.actor}</td>
              <td className={`num ${d.neg ? 'neg' : ''}`} style={{ textAlign: 'right' }}>{d.cents == null ? '' : `${d.neg ? '−' : ''}${peso(d.cents)}`}</td>
            </tr>); })}</tbody></table>
        </div>
      )}
    </div>
  );
}

const SECTIONS = { staff: 'Staff', sell: 'Items + packages', codes: 'Discount codes', reports: 'Reports + alerts' } as const;
type Sec = keyof typeof SECTIONS;

export function Setup({ from, to }: { from: string; to: string }) {
  const [sec, setSec] = useState<Sec>('staff');
  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="seg" role="group" aria-label={t('Setup')}>
        {(Object.keys(SECTIONS) as Sec[]).map((k) => <button key={k} type="button" aria-pressed={sec === k} onClick={() => setSec(k)}>{t(SECTIONS[k])}</button>)}
      </div>
      {sec === 'staff' && <Staff />}
      {sec === 'sell' && <SellSetup />}
      {sec === 'codes' && <Codes />}
      {sec === 'reports' && <Reports from={from} to={to} />}
    </div>
  );
}

// ───────── staff ─────────
type StaffData = {
  staff: { id: string; role: string; name: string; email: string; open_shift: { opened_at: string } | null }[];
  invites: { email: string; role: string; at: string }[];
  shifts: { id: string; who: string; opened_at: string; closed_at: string | null; opening: number; expected: number | null; counted: number | null; note: string }[];
};
const ROLE: Record<string, string> = { owner: 'Owner', staff: 'Desk', player: 'No access' };

function Staff() {
  const { club, me, toast } = useApp();
  const r = useLoad(() => api.rpc<StaffData>('list_staff', { p_club: club.id }), [club.id]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('staff');
  const [busy, setBusy] = useState(false);
  async function set(em: string, ro: string) {
    setBusy(true);
    try { const x = await api.rpc<{ pending: boolean }>('set_staff', { p_club: club.id, p_email: em, p_role: ro }); toast(x.pending ? t('Saved · applies when they sign in') : t('Saved')); setEmail(''); r.reload(true); }
    catch (e) { toast(errText(e), 'err'); }
    finally { setBusy(false); }
  }
  if (r.error) return <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  return (
    <div className="stack" style={{ gap: 20 }}>
      <form className="row" style={{ gap: 10 }} onSubmit={(e) => { e.preventDefault(); set(email, role); }}>
        <input className="input grow" type="email" placeholder={t('Their email')} value={email} onChange={(e) => setEmail(e.target.value)} aria-label={t('Email')} />
        <select className="input" style={{ width: 'auto' }} value={role} onChange={(e) => setRole(e.target.value)} aria-label={t('Role')}>
          <option value="staff">{t('Desk')}</option><option value="owner">{t('Owner')}</option>
        </select>
        <button className="btn primary" disabled={busy || !email.includes('@')}>{t('Add')}</button>
      </form>
      <div className="list">
        {d.staff.map((s) => (
          <div key={s.id} className="person">
            <div className="avatar">{(s.name || s.email || '?').slice(0, 2).toUpperCase()}</div>
            <div><div className="row" style={{ gap: 8 }}><b>{s.name || s.email}</b><span className={`tag ${s.role === 'owner' ? 'peri' : ''}`}>{t(ROLE[s.role])}</span>
              {s.open_shift && <span className="tag volt">{t('on shift')}</span>}</div>
              <div className="small muted">{s.email}</div></div>
            {s.id !== me?.user_id && (
              <div className="row actions">
                <select className="input" style={{ height: 36, width: 'auto' }} value={s.role} disabled={busy} onChange={(e) => set(s.email, e.target.value)} aria-label={t('Role')}>
                  {Object.keys(ROLE).map((k) => <option key={k} value={k}>{t(ROLE[k])}</option>)}
                </select>
              </div>
            )}
          </div>
        ))}
        {d.invites.map((i) => (
          <div key={i.email} className="person">
            <div className="avatar">…</div>
            <div><div className="row" style={{ gap: 8 }}><b>{i.email}</b><span className="tag">{t(ROLE[i.role])}</span></div>
              <div className="small muted">{t('Waiting for first sign-in')}</div></div>
            <div className="row actions"><button className="btn sm ghost" disabled={busy} onClick={() => set(i.email, 'player')}>{t('Remove')}</button></div>
          </div>
        ))}
      </div>
      <h3>{t('Shifts')}</h3>
      {!d.shifts.length ? <div className="card"><Empty title={t('No shifts yet')} /></div> : (
        <div className="card" style={{ padding: '6px 18px' }}>
          <table className="t money-t">
            <thead><tr><th>{t('Started')}</th><th>{t('Who')}</th><th style={{ textAlign: 'right' }}>{t('Expected')}</th><th style={{ textAlign: 'right' }}>{t('Counted')}</th><th style={{ textAlign: 'right' }}>{t('Difference')}</th></tr></thead>
            <tbody>{d.shifts.map((s) => { const diff = s.counted != null && s.expected != null ? s.counted - s.expected : null; return (
              <tr key={s.id}>
                <td className="num faint" style={{ whiteSpace: 'nowrap' }}>{fmtDay(s.opened_at)} {fmtTime(s.opened_at)}{s.closed_at ? `–${fmtTime(s.closed_at)}` : ''}</td>
                <td>{s.who}{s.note ? <span className="small faint"> · {s.note}</span> : ''}</td>
                <td className="num" style={{ textAlign: 'right' }}>{s.expected != null ? peso(s.expected) : ''}</td>
                <td className="num" style={{ textAlign: 'right' }}>{s.counted != null ? peso(s.counted) : t('open')}</td>
                <td className={`num ${diff && diff < 0 ? 'neg' : ''}`} style={{ textAlign: 'right' }}>{diff == null ? '' : diff === 0 ? '✓' : `${diff < 0 ? '−' : '+'}${peso(Math.abs(diff))}`}</td>
              </tr>); })}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ───────── items, packages, membership ─────────
function SellSetup() {
  const { club, toast } = useApp();
  const r = useLoad(() => api.rpc<Catalog>('list_catalog', { p_club: club.id }), [club.id]);
  const [prod, setProd] = useState<Partial<Product> | null>(null);
  const [pkg, setPkg] = useState<Partial<Pkg> | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  if (r.error) return <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} />;
  if (!r.data) return <Loading />;
  const c = r.data;
  const done = () => { setProd(null); setPkg(null); r.reload(true); };
  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="toolbar"><h3>{t('Items and rentals')}</h3><button className="btn sm" onClick={() => setProd({ kind: 'shop', active: true })}>{t('+ Item')}</button></div>
      {!c.products.length ? <div className="card"><Empty title={t('No items yet')}>{t('Balls, drinks, paddle rental…')}</Empty></div> : (
        <div className="card" style={{ padding: '6px 18px' }}><table className="t money-t"><tbody>{c.products.map((p) => (
          <tr key={p.id} className={p.active ? '' : 'voided'} onClick={() => setProd(p)} style={{ cursor: 'pointer' }}>
            <td style={{ fontWeight: 700 }}>{p.name}</td><td className="faint">{t(p.kind === 'rental' ? 'Rental' : 'Shop')}</td>
            <td className="faint">{p.stock == null ? '' : t('{n} in stock', { n: p.stock })}</td>
            <td className="num" style={{ textAlign: 'right' }}>{peso(p.price_cents)}</td></tr>))}</tbody></table></div>
      )}
      <div className="toolbar"><h3>{t('Prepaid hour packages')}</h3><button className="btn sm" onClick={() => setPkg({ hours: 10, valid_days: 90, active: true })}>{t('+ Package')}</button></div>
      {!c.packages.length ? <div className="card"><Empty title={t('No packages yet')}>{t('e.g. 10 hours for the price of 8')}</Empty></div> : (
        <div className="card" style={{ padding: '6px 18px' }}><table className="t money-t"><tbody>{c.packages.map((p) => (
          <tr key={p.id} className={p.active ? '' : 'voided'} onClick={() => setPkg(p)} style={{ cursor: 'pointer' }}>
            <td style={{ fontWeight: 700 }}>{p.name}</td><td className="faint">{t('{n} h · {d} days', { n: Number(p.hours), d: p.valid_days })}</td>
            <td className="faint">{t('{a} per hour', { a: peso(p.price_cents / Number(p.hours)) })}</td>
            <td className="num" style={{ textAlign: 'right' }}>{peso(p.price_cents)}</td></tr>))}</tbody></table></div>
      )}
      <div className="toolbar"><h3>{t('Membership')}</h3>
        <div className="row"><b className="num">{c.membership.month_cents ? t('{a} / month', { a: peso(c.membership.month_cents) }) : t('Not sold')}</b>
          <button className="btn sm" onClick={() => setMonth(c.membership.month_cents ? String(c.membership.month_cents / 100) : '')}>{t('Edit')}</button></div>
      </div>
      {prod && <ProductSheet p={prod} onClose={() => setProd(null)} onDone={done} />}
      {pkg && <PackageSheet p={pkg} onClose={() => setPkg(null)} onDone={done} />}
      {month !== null && (
        <Sheet onClose={() => setMonth(null)} title={t('Membership price')}>
          <form className="stack" style={{ gap: 16 }} onSubmit={async (e) => {
            e.preventDefault();
            try { await api.rpc('set_membership_price', { p_club: club.id, p_month_cents: toCents(month) }); toast(t('Saved')); setMonth(null); r.reload(true); }
            catch (er) { toast(errText(er), 'err'); }
          }}>
            <label className="field"><span>{t('Per month (0 = not sold at the desk)')}</span><input className="input num" inputMode="decimal" value={month} onChange={(e) => setMonth(e.target.value)} placeholder="₱0" autoFocus /></label>
            <button className="btn primary lg block">{t('Save')}</button>
          </form>
        </Sheet>
      )}
    </div>
  );
}

function ProductSheet({ p, onClose, onDone }: { p: Partial<Product>; onClose: () => void; onDone: () => void }) {
  const { club, toast } = useApp();
  const [name, setName] = useState(p.name ?? '');
  const [kind, setKind] = useState(p.kind ?? 'shop');
  const [price, setPrice] = useState(p.price_cents != null ? String(p.price_cents / 100) : '');
  const [stock, setStock] = useState(p.stock != null ? String(p.stock) : '');
  const [active, setActive] = useState(p.active ?? true);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet onClose={onClose} title={p.id ? t('Edit item') : t('New item')}>
      <form className="stack" style={{ gap: 16 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true);
        try { await api.rpc('save_product', { p_club: club.id, p_id: p.id ?? null, p_name: name, p_kind: kind, p_price_cents: toCents(price), p_stock: stock.trim() === '' ? null : parseInt(stock, 10), p_active: active }); toast(t('Saved')); onDone(); }
        catch (er) { toast(errText(er), 'err'); setBusy(false); }
      }}>
        <div className="seg" role="group" aria-label={t('Kind')}>
          <button type="button" aria-pressed={kind === 'shop'} onClick={() => setKind('shop')}>{t('Shop')}</button>
          <button type="button" aria-pressed={kind === 'rental'} onClick={() => setKind('rental')}>{t('Rental')}</button>
        </div>
        <label className="field"><span>{t('Name')}</span><input className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
        <div className="row" style={{ gap: 12 }}>
          <label className="field grow"><span>{t('Price')}</span><input className="input num" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="₱0" /></label>
          <label className="field grow"><span>{t('Stock (blank = no count)')}</span><input className="input num" inputMode="numeric" value={stock} onChange={(e) => setStock(e.target.value.replace(/\D/g, ''))} /></label>
        </div>
        <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /><span>{t('On sale')}</span></label>
        <button className="btn primary lg block" disabled={busy || !name.trim()}>{busy ? <Spinner /> : t('Save')}</button>
      </form>
    </Sheet>
  );
}

function PackageSheet({ p, onClose, onDone }: { p: Partial<Pkg>; onClose: () => void; onDone: () => void }) {
  const { club, toast } = useApp();
  const [name, setName] = useState(p.name ?? '');
  const [hours, setHours] = useState(String(p.hours ?? 10));
  const [price, setPrice] = useState(p.price_cents != null ? String(p.price_cents / 100) : '');
  const [days, setDays] = useState(String(p.valid_days ?? 90));
  const [active, setActive] = useState(p.active ?? true);
  const [busy, setBusy] = useState(false);
  const h = parseFloat(hours) || 0;
  const full = h * club.price_per_hour_cents;
  const cents = toCents(price);
  return (
    <Sheet onClose={onClose} title={p.id ? t('Edit package') : t('New package')}>
      <form className="stack" style={{ gap: 16 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true);
        try { await api.rpc('save_package', { p_club: club.id, p_id: p.id ?? null, p_name: name || t('{n} hours', { n: h }), p_hours: h, p_price_cents: cents, p_valid_days: parseInt(days, 10) || 90, p_active: active }); toast(t('Saved')); onDone(); }
        catch (er) { toast(errText(er), 'err'); setBusy(false); }
      }}>
        <label className="field"><span>{t('Name')}</span><input className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('{n} hours', { n: h || 10 })} /></label>
        <div className="row" style={{ gap: 12 }}>
          <label className="field grow"><span>{t('Court hours')}</span><input className="input num" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} /></label>
          <label className="field grow"><span>{t('Price')}</span><input className="input num" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="₱0" /></label>
          <label className="field grow"><span>{t('Good for (days)')}</span><input className="input num" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} /></label>
        </div>
        {h > 0 && cents > 0 && <p className="small muted">{cents < full ? t('{a} off the normal {b}', { a: peso(full - cents), b: peso(full) }) : t('Normal price is {b}', { b: peso(full) })}</p>}
        <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /><span>{t('On sale')}</span></label>
        <button className="btn primary lg block" disabled={busy || h <= 0 || cents <= 0}>{busy ? <Spinner /> : t('Save')}</button>
      </form>
    </Sheet>
  );
}

// ───────── discount codes ─────────
type Code = { id: string; code: string; kind: 'percent' | 'amount'; value: number; starts_on: string | null; ends_on: string | null; max_uses: number | null; uses: number; active: boolean; note: string; given_cents: number };

function Codes() {
  const { club } = useApp();
  const r = useLoad(() => api.rpc<Code[]>('list_discounts', { p_club: club.id }), [club.id]);
  const [edit, setEdit] = useState<Partial<Code> | null>(null);
  const off = (c: Partial<Code>) => (c.kind === 'percent' ? `${c.value}%` : peso(c.value ?? 0));
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="toolbar"><span className="muted">{t('Players type these when booking.')}</span><button className="btn primary" onClick={() => setEdit({ kind: 'percent', value: 10, active: true })}>{t('+ Code')}</button></div>
      {r.error ? <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} /> : !r.data ? <Loading /> : !r.data.length ? <div className="card"><Empty title={t('No codes yet')} /></div> : (
        <div className="card" style={{ padding: '6px 18px' }}><table className="t money-t">
          <thead><tr><th>{t('Code')}</th><th>{t('Off')}</th><th>{t('Dates')}</th><th style={{ textAlign: 'right' }}>{t('Used')}</th><th style={{ textAlign: 'right' }}>{t('Given away')}</th></tr></thead>
          <tbody>{r.data.map((c) => (
            <tr key={c.id} className={c.active ? '' : 'voided'} onClick={() => setEdit(c)} style={{ cursor: 'pointer' }}>
              <td style={{ fontWeight: 750, fontFamily: 'var(--mono, monospace)' }}>{c.code}</td><td>{off(c)}</td>
              <td className="faint">{c.starts_on || c.ends_on ? `${c.starts_on ? fmtDay(c.starts_on + 'T12:00:00+08:00') : '…'} – ${c.ends_on ? fmtDay(c.ends_on + 'T12:00:00+08:00') : '…'}` : t('Any time')}</td>
              <td className="num" style={{ textAlign: 'right' }}>{c.uses}{c.max_uses ? ` / ${c.max_uses}` : ''}</td>
              <td className="num" style={{ textAlign: 'right' }}>{peso(c.given_cents)}</td>
            </tr>))}</tbody></table></div>
      )}
      {edit && <CodeSheet c={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); r.reload(true); }} />}
    </div>
  );
}

function CodeSheet({ c, onClose, onDone }: { c: Partial<Code>; onClose: () => void; onDone: () => void }) {
  const { club, toast } = useApp();
  const [code, setCode] = useState(c.code ?? '');
  const [kind, setKind] = useState<'percent' | 'amount'>(c.kind ?? 'percent');
  const [value, setValue] = useState(c.value != null ? String(c.kind === 'amount' ? c.value / 100 : c.value) : '');
  const [starts, setStarts] = useState(c.starts_on ?? '');
  const [ends, setEnds] = useState(c.ends_on ?? '');
  const [max, setMax] = useState(c.max_uses != null ? String(c.max_uses) : '');
  const [note, setNote] = useState(c.note ?? '');
  const [active, setActive] = useState(c.active ?? true);
  const [busy, setBusy] = useState(false);
  const v = kind === 'percent' ? parseInt(value, 10) || 0 : toCents(value);
  return (
    <Sheet onClose={onClose} title={c.id ? c.code ?? '' : t('New code')}>
      <form className="stack" style={{ gap: 16 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true);
        try {
          await api.rpc('save_discount', { p_club: club.id, p_id: c.id ?? null, p_code: code, p_kind: kind, p_value: v, p_starts: starts || null, p_ends: ends || null,
            p_max_uses: max ? parseInt(max, 10) : null, p_active: active, p_note: note });
          toast(t('Saved')); onDone();
        } catch (er) { toast(errText(er), 'err'); setBusy(false); }
      }}>
        <label className="field"><span>{t('Code')}</span><input className="input" style={{ textTransform: 'uppercase' }} maxLength={20} value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/\s/g, ''))} placeholder="SUMMER10" autoFocus /></label>
        <div className="row" style={{ gap: 12, alignItems: 'end' }}>
          <div className="seg" role="group" aria-label={t('Kind')}>
            <button type="button" aria-pressed={kind === 'percent'} onClick={() => setKind('percent')}>%</button>
            <button type="button" aria-pressed={kind === 'amount'} onClick={() => setKind('amount')}>₱</button>
          </div>
          <label className="field grow"><span>{t('Off')}</span><input className="input num" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></label>
          <label className="field grow"><span>{t('Max uses')}</span><input className="input num" inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value.replace(/\D/g, ''))} placeholder="∞" /></label>
        </div>
        <div className="row" style={{ gap: 12 }}>
          <label className="field grow"><span>{t('From')}</span><input className="input" type="date" value={starts} onChange={(e) => setStarts(e.target.value)} /></label>
          <label className="field grow"><span>{t('Until')}</span><input className="input" type="date" value={ends} onChange={(e) => setEnds(e.target.value)} /></label>
        </div>
        <label className="field"><span>{t('Note (optional)')}</span><input className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /><span>{t('Active')}</span></label>
        <button className="btn primary lg block" disabled={busy || code.length < 3 || v <= 0}>{busy ? <Spinner /> : t('Save')}</button>
      </form>
    </Sheet>
  );
}

// ───────── reports + alerts ─────────
type Health = { ok: boolean; at: string; detail: string };
type Rs = { report_emails: string[]; alert_till_cents: number; health: Record<string, Health>; last_ok_backup: string | null };

function Reports({ from, to }: { from: string; to: string }) {
  const { club, toast } = useApp();
  const r = useLoad(() => api.rpc<Rs>('report_settings', { p_club: club.id }), [club.id]);
  const [emails, setEmails] = useState<string | null>(null);
  const [till, setTill] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (r.error) return <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  const em = emails ?? d.report_emails.join(', ');
  const tl = till ?? String(d.alert_till_cents / 100);
  const dirty = emails !== null || till !== null;
  const CHECK: Record<string, string> = { backup: 'Backup', site: 'Website' };
  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="card stack" style={{ gap: 16 }}>
        <label className="field"><span>{t('Also send reports + alerts to')}</span>
          <textarea className="input" rows={2} value={em} onChange={(e) => setEmails(e.target.value)} placeholder="partner@email.com, investor@email.com" /></label>
        <label className="field"><span>{t('Alert when a cash count is off by')}</span>
          <input className="input num" inputMode="decimal" style={{ maxWidth: 200 }} value={tl} onChange={(e) => setTill(e.target.value)} /></label>
        <p className="small muted">{t('Weekly report every Monday, monthly on the 1st, with the Excel file attached.')}</p>
        <div className="row">
          <button className="btn primary" disabled={busy || !dirty} onClick={async () => {
            setBusy(true);
            try { await api.rpc('set_report_settings', { p_club: club.id, p_emails: em.split(/[\s,;]+/).filter(Boolean), p_alert_till_cents: toCents(tl) }); toast(t('Saved')); setEmails(null); setTill(null); r.reload(true); }
            catch (e) { toast(errText(e), 'err'); } finally { setBusy(false); }
          }}>{t('Save')}</button>
          <button className="btn" disabled={busy} onClick={async () => {
            setBusy(true);
            try { const x = await api.rpc<{ queued: number }>('send_report_now', { p_club: club.id, p_from: from, p_to: to }); toast(t('Report sent to {n} people', { n: x.queued })); }
            catch (e) { toast(errText(e), 'err'); } finally { setBusy(false); }
          }}>{t('Send this period now')}</button>
        </div>
      </div>
      <h3>{t('System health')}</h3>
      <div className="list">
        {['backup', 'site'].map((k) => { const h = d.health[k]; return (
          <div key={k} className="person">
            <div className={`avatar ${h ? (h.ok ? 'm' : 'bad') : ''}`}>{h ? (h.ok ? '✓' : '!') : '–'}</div>
            <div><b>{t(CHECK[k])}</b>
              <div className="small muted">{!h ? t('No check yet') : `${h.ok ? t('OK') : t('Failing')} · ${fmtDay(h.at)} ${fmtTime(h.at)}${h.detail ? ` · ${h.detail}` : ''}`}</div>
              {k === 'backup' && d.last_ok_backup && h && !h.ok && <div className="small muted">{t('Last good backup {when}', { when: `${fmtDay(d.last_ok_backup)} ${fmtTime(d.last_ok_backup)}` })}</div>}
            </div>
          </div>); })}
      </div>
    </div>
  );
}
