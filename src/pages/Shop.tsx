import { useEffect, useState } from 'react';
import { api } from '../api';
import { Empty, ErrorBox, Loading, Sheet, Spinner } from '../components/Sheet';
import { useApp } from '../ctx';
import { t } from '../i18n';
import { errText, fmtTime, localDate, peso, useLoad } from '../lib';

export type Product = { id: string; name: string; kind: 'shop' | 'rental'; price_cents: number; stock: number | null; active: boolean };
export type Pkg = { id: string; name: string; hours: number; price_cents: number; valid_days: number; active: boolean };
export type Catalog = { products: Product[]; packages: Pkg[]; membership: { month_cents: number } };
type Shift = { id: string; opened_at: string; opening: number; cash_in: number; expected: number } | null;
type Sale = { id: string; kind: string; label: string; qty: number; amount_cents: number; method: string; at: string; who: string | null; by: string | null; voided: boolean };
type Person = { id: string; name: string; email: string | null; phone: string | null };
type Item = { kind: 'shop' | 'rental' | 'package' | 'membership'; ref: string; name: string; cents: number; stock?: number | null; hours?: number };

const PAY = ['cash', 'gcash', 'maya', 'bank', 'card'] as const;
const PAY_LABEL: Record<string, string> = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', bank: 'Bank', card: 'Card', other: 'Other' };
export const toCents = (s: string) => Math.round((parseFloat(s.replace(/[^\d.]/g, '')) || 0) * 100);
const cashChanged = () => window.dispatchEvent(new Event('tira:cash'));

/** Shift strip at the top of the desk: open with a cash count, close with a cash count. */
export function ShiftBar() {
  const { club, toast } = useApp();
  const s = useLoad(() => api.rpc<Shift>('my_shift', { p_club: club.id }), [club.id]);
  const [sheet, setSheet] = useState<'open' | 'close' | null>(null);
  const [amt, setAmt] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { const f = () => s.reload(true); window.addEventListener('tira:cash', f); return () => window.removeEventListener('tira:cash', f); }, [s.reload]);
  if (s.error || s.loading && s.data === undefined) return null;
  const sh = s.data;

  async function submit() {
    setBusy(true);
    try {
      if (sheet === 'open') { await api.rpc('open_shift', { p_club: club.id, p_opening_cents: toCents(amt) }); toast(t('Shift started')); }
      else {
        const r = await api.rpc<{ diff: number }>('close_shift', { p_club: club.id, p_counted_cents: toCents(amt), p_note: note });
        toast(r.diff === 0 ? t('Shift closed · cash matches') : t(r.diff < 0 ? 'Shift closed · {amount} short' : 'Shift closed · {amount} over', { amount: peso(Math.abs(r.diff)) }), r.diff === 0 ? 'ok' : 'err');
      }
      setSheet(null); setAmt(''); setNote(''); s.reload(true);
    } catch (e) { toast(errText(e), 'err'); }
    finally { setBusy(false); }
  }

  return (
    <>
      <div className={`shiftbar ${sh ? 'on' : ''}`}>
        {sh ? <span><b>{t('On shift')}</b> · {t('since {time}', { time: fmtTime(sh.opened_at) })} · {t('{amount} cash in drawer', { amount: peso(sh.expected) })}</span>
          : <span className="muted">{t('No shift open')}</span>}
        <button className="btn sm" onClick={() => setSheet(sh ? 'close' : 'open')}>{sh ? t('End shift') : t('Start shift')}</button>
      </div>
      {sheet && (
        <Sheet onClose={() => setSheet(null)} title={sheet === 'open' ? t('Start shift') : t('End shift')}>
          <form className="stack" style={{ gap: 16 }} onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <label className="field"><span>{sheet === 'open' ? t('Cash in the drawer now') : t('Cash you counted')}</span>
              <input className="input num" inputMode="decimal" placeholder="₱0" value={amt} onChange={(e) => setAmt(e.target.value)} autoFocus /></label>
            {sheet === 'close' && sh && <p className="small muted">{t('Started with {a} · took {b} cash', { a: peso(sh.opening), b: peso(sh.cash_in) })}</p>}
            {sheet === 'close' && <label className="field"><span>{t('Note (optional)')}</span><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></label>}
            <button className="btn primary lg block" disabled={busy || amt.trim() === ''}>{busy ? <Spinner /> : sheet === 'open' ? t('Start shift') : t('Close · {amount}', { amount: peso(toCents(amt)) })}</button>
          </form>
        </Sheet>
      )}
    </>
  );
}

export function Shop() {
  const { club, me, toast, ask } = useApp();
  const today = localDate(0, club.timezone);
  const cat = useLoad(() => api.rpc<Catalog>('list_catalog', { p_club: club.id }), [club.id]);
  const sales = useLoad(() => api.rpc<Sale[]>('list_sales', { p_club: club.id, p_from: today, p_to: today }), [today]);
  const [item, setItem] = useState<Item | null>(null);

  if (cat.error) return <ErrorBox text={errText(cat.error)} onRetry={() => cat.reload()} />;
  if (!cat.data) return <Loading />;
  const c = cat.data;
  const items: Item[] = [
    ...c.products.filter((p) => p.active).map((p) => ({ kind: p.kind, ref: p.id, name: p.name, cents: p.price_cents, stock: p.stock })),
    ...c.packages.filter((p) => p.active).map((p) => ({ kind: 'package' as const, ref: p.id, name: p.name, cents: p.price_cents, hours: Number(p.hours) })),
    ...(c.membership.month_cents > 0 ? [{ kind: 'membership' as const, ref: '1', name: t('Membership'), cents: c.membership.month_cents }] : []),
  ];
  const live = (sales.data ?? []).filter((x) => !x.voided);
  const total = live.reduce((s, x) => s + x.amount_cents, 0);
  const KIND: Record<string, string> = { shop: 'Shop', rental: 'Rental', package: 'Package', membership: 'Membership' };

  return (
    <div className="stack" style={{ gap: 20 }}>
      {!items.length ? (
        <div className="card"><Empty title={t('Nothing to sell yet')}>{me?.role === 'owner' ? t('Add items in Money → Setup.') : t('Ask the owner to add items.')}</Empty></div>
      ) : (
        <div className="sell-grid">
          {items.map((i) => (
            <button key={i.kind + i.ref} type="button" className={`sell ${i.kind}`} disabled={i.stock === 0} onClick={() => setItem(i)}>
              <span className="k">{t(KIND[i.kind])}</span>
              <b>{i.name}</b>
              <span className="num">{peso(i.cents)}{i.kind === 'membership' ? ` / ${t('month')}` : ''}</span>
              {i.stock != null && <span className="small faint">{i.stock === 0 ? t('Sold out') : t('{n} left', { n: i.stock })}</span>}
              {i.hours != null && <span className="small faint">{t('{n} court hours', { n: i.hours })}</span>}
            </button>
          ))}
        </div>
      )}
      <div className="toolbar"><h3>{t('Sold today')}</h3><b className="num">{peso(total)}</b></div>
      {sales.error ? <ErrorBox text={errText(sales.error)} /> : !sales.data ? <Loading /> : !sales.data.length ? <div className="card"><Empty title={t('No sales yet today')} /></div> : (
        <div className="card" style={{ padding: '6px 18px' }}>
          <table className="t money-t"><tbody>{sales.data.map((x) => (
            <tr key={x.id} className={x.voided ? 'voided' : ''}>
              <td className="num faint">{fmtTime(x.at)}</td>
              <td style={{ fontWeight: 700 }}>{x.label}{x.qty > 1 && x.kind !== 'membership' ? ` ×${x.qty}` : ''}</td>
              <td className="faint">{[x.who, t(PAY_LABEL[x.method] ?? x.method), x.by].filter(Boolean).join(' · ')}</td>
              <td className="num" style={{ textAlign: 'right' }}>{x.voided ? t('voided') : peso(x.amount_cents)}</td>
              <td style={{ width: 1 }}>{me?.role === 'owner' && !x.voided && <button className="btn sm ghost" aria-label={t('Void')} onClick={async () => {
                const why = await ask({ title: t('Void this sale?'), body: `${x.label} · ${peso(x.amount_cents)}`, ok: t('Void'), reasons: [t('Wrong item'), t('Refunded')] });
                if (why === null) return;
                try { await api.rpc('void_sale', { p_sale: x.id, p_reason: why }); toast(t('Voided')); sales.reload(true); cat.reload(true); cashChanged(); } catch (e) { toast(errText(e), 'err'); }
              }}>✕</button>}</td>
            </tr>))}</tbody></table>
        </div>
      )}
      {item && <SellSheet item={item} onClose={() => setItem(null)} onDone={() => { setItem(null); sales.reload(true); cat.reload(true); cashChanged(); }} />}
    </div>
  );
}

function SellSheet({ item, onClose, onDone }: { item: Item; onClose: () => void; onDone: () => void }) {
  const { club, toast } = useApp();
  const [qty, setQty] = useState(1);
  const [method, setMethod] = useState<string>('cash');
  const [person, setPerson] = useState<Person | null>(null);
  const [busy, setBusy] = useState(false);
  const needsPerson = item.kind === 'package' || item.kind === 'membership';
  const max = item.stock ?? 99;
  const cents = item.cents * qty;

  async function sell() {
    setBusy(true);
    try {
      await api.rpc('record_sale', { p_club: club.id, p_kind: item.kind, p_ref: item.kind === 'membership' ? String(qty) : item.ref,
        p_qty: qty, p_contact: person?.id ?? null, p_method: method, p_amount_cents: null });
      toast(t('Sold · {amount}', { amount: peso(cents) })); onDone();
    } catch (e) { toast(errText(e), 'err'); setBusy(false); }
  }

  return (
    <Sheet onClose={onClose} title={item.name}>
      <div className="stack" style={{ gap: 16 }}>
        {item.kind !== 'package' && (
          <div className="field"><span>{item.kind === 'membership' ? t('Months') : t('How many')}</span>
            <div className="stepper">
              <button type="button" className="btn" disabled={qty <= 1} onClick={() => setQty(qty - 1)} aria-label={t('Less')}>−</button>
              <b className="num">{qty}</b>
              <button type="button" className="btn" disabled={qty >= Math.min(max, item.kind === 'membership' ? 12 : 99)} onClick={() => setQty(qty + 1)} aria-label={t('More')}>+</button>
            </div>
          </div>
        )}
        <PersonPick value={person} onChange={setPerson} label={needsPerson ? t('Who') : t('Who (optional)')} />
        <div className="chips" role="radiogroup" aria-label={t('Paid how?')}>
          {PAY.map((m) => <button key={m} type="button" className="chip" aria-pressed={method === m} onClick={() => setMethod(m)}>{t(PAY_LABEL[m])}</button>)}
        </div>
        <button className="btn primary lg block" disabled={busy || (needsPerson && !person)} onClick={sell}>{busy ? <Spinner /> : t('Sell · {amount}', { amount: peso(cents) })}</button>
      </div>
    </Sheet>
  );
}

/** Find someone already in Members by name, email or phone. */
export function PersonPick({ value, onChange, label }: { value: Person | null; onChange: (p: Person | null) => void; label: string }) {
  const { club } = useApp();
  const [q, setQ] = useState('');
  const res = useLoad(() => (q.trim().length < 2 ? Promise.resolve([] as Person[]) : api.rpc<Person[]>('search_contacts', { p_club: club.id, p_q: q })), [q]);
  if (value) return (
    <div className="field"><span>{label}</span>
      <div className="picked"><b>{value.name || value.email}</b><span className="small muted">{value.email ?? value.phone ?? ''}</span>
        <button type="button" className="btn sm ghost" onClick={() => onChange(null)}>{t('Change')}</button></div>
    </div>
  );
  return (
    <div className="field"><span>{label}</span>
      <input className="input" placeholder={t('Search name, email or phone')} value={q} onChange={(e) => setQ(e.target.value)} />
      {!!res.data?.length && (
        <div className="pick-list">{res.data.slice(0, 6).map((p) => (
          <button key={p.id} type="button" onClick={() => { onChange(p); setQ(''); }}><b>{p.name || '—'}</b><span className="small muted">{p.email ?? p.phone ?? ''}</span></button>
        ))}</div>
      )}
    </div>
  );
}
