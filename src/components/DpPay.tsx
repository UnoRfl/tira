import { useState } from 'react';
import { api } from '../api';
import { useApp } from '../ctx';
import { errText, peso, type Booking } from '../lib';
import { Spinner } from './Sheet';

/** Reservation fee step: QR + number, then the GCash/Maya reference. The desk confirms it. */
export function DpPay({ booking, onDone }: { booking: Booking; onDone: (b: Booking) => void }) {
  const { club, toast } = useApp();
  const dp = club.dp;
  const to = { name: booking.pay_to?.name || dp?.gcash_name || '', number: booking.pay_to?.number || dp?.gcash_number || '', qr: booking.pay_to?.qr || dp?.qr || '' };
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const amount = booking.dp_cents ?? 0;
  const qr = to.qr ? (/^(https?|data):/.test(to.qr) ? to.qr : import.meta.env.BASE_URL + to.qr.replace(/^\//, '')) : '';
  const digits = ref.replace(/[^0-9a-z]/gi, '');

  async function send(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try { onDone(await api.rpc<Booking>('submit_dp', { p_booking: booking.id, p_ref: ref })); }
    catch (er) { setErr(errText(er)); }
    finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(to.number.replace(/\s/g, '')); toast('Number copied'); } catch { /* no clipboard */ }
  }

  return (
    <form className="dp stack" style={{ gap: 14 }} onSubmit={send}>
      <div className="dp-pay">
        {qr ? <img className="dp-qr" src={qr} alt="GCash QR code to pay the fee" /> : <div className="dp-qr empty" aria-hidden>QR</div>}
        <div className="stack" style={{ gap: 4 }}>
          <span className="eyebrow">Reservation fee</span>
          <b className="dp-amt">{peso(amount)}</b>
          <span className="small muted">GCash or Maya</span>
          {to.number && (
            <button type="button" className="dp-num" onClick={copy} title="Copy number">
              {to.number}{to.name && <small>{to.name}</small>}
            </button>
          )}
        </div>
      </div>
      <label className="field"><span>Reference no.</span>
        <input className="input num" inputMode="numeric" autoComplete="off" placeholder="From your receipt" value={ref}
          onChange={(e) => setRef(e.target.value)} aria-describedby="dp-hint" />
      </label>
      {err && <div className="note err">{err}</div>}
      <button className="btn accent lg block" disabled={busy || digits.length < 6}>{busy ? <Spinner /> : 'I’ve sent it'}</button>
      <p id="dp-hint" className="muted tiny" style={{ textAlign: 'center', margin: 0 }}>
        {peso(booking.price_cents - amount)} at the desk · refundable up to {Math.round((dp?.refund_min ?? 1440) / 60)} h before
      </p>
    </form>
  );
}

/** One-line reservation fee state for lists. */
export function dpLine(b: Booking): string {
  const a = peso(b.dp_cents ?? 0);
  switch (b.dp_status) {
    case 'due': return `Fee ${a} not sent`;
    case 'submitted': return `Fee ${a} sent · desk checking`;
    case 'verified': return `Fee ${a} paid · ${peso(b.price_cents - (b.dp_cents ?? 0))} at desk`;
    case 'refund_due': return `Fee ${a} to refund`;
    case 'refunded': return `Fee ${a} refunded`;
    case 'forfeited': return `Fee ${a} kept`;
    case 'rejected': return `Fee not found`;
    default: return '';
  }
}
