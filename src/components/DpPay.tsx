import { useState } from 'react';
import { api } from '../api';
import { useApp } from '../ctx';
import { errText, peso, type Booking } from '../lib';
import { Spinner } from './Sheet';
import { ahead } from './BookingSheet';
import { t } from '../i18n';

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
  const balance = booking.price_cents - amount;

  async function send(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try { onDone(await api.rpc<Booking>('submit_dp', { p_booking: booking.id, p_ref: ref })); }
    catch (er) { setErr(errText(er)); }
    finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(to.number.replace(/\s/g, '')); toast(t('Number copied')); }
    catch { toast(t('Couldn’t copy. Type the number into GCash.'), 'info'); }
  }

  return (
    <form className="dp stack" style={{ gap: 14 }} onSubmit={send}>
      <div className="dp-pay">
        {qr ? <img className="dp-qr" src={qr} alt={t('GCash QR code to pay the fee')} /> : <div className="dp-qr empty" aria-hidden>QR</div>}
        <div className="stack" style={{ gap: 4 }}>
          <span className="dp-label">{balance > 0 ? t('Reservation fee') : t('Pay ahead')}</span>
          <b className="dp-amt">{peso(amount)}</b>
          <span className="small muted">{t('GCash or Maya')}</span>
          {to.number && (
            <button type="button" className="dp-num" onClick={copy} title={t('Copy number')}>
              {to.number}{to.name && <small>{to.name}</small>}
            </button>
          )}
          {qr && <div className="dp-actions"><a className="btn sm" href={qr} download="tira-gcash-qr.png">{t('Save QR')}</a></div>}
        </div>
      </div>
      {qr && <p className="tiny muted" style={{ margin: 0 }}>{t('Paying on this phone? Save the QR, then in GCash tap Scan QR → Upload QR.')}</p>}
      <label className="field"><span>{t('Reference no.')}</span>
        <input className="input num" inputMode="text" autoCapitalize="characters" autoComplete="off" placeholder={t('From your receipt')} value={ref}
          onChange={(e) => setRef(e.target.value)} aria-describedby="dp-hint" />
      </label>
      {err && <div className="note err">{err}</div>}
      <button className="btn accent lg block" disabled={busy || digits.length < 6}>{busy ? <Spinner /> : t('I’ve sent it')}</button>
      <p id="dp-hint" className="muted tiny" style={{ textAlign: 'center', margin: 0 }}>
        {balance > 0 ? t('{x} at the desk', { x: peso(balance) }) : t('Paid in full')} · {t('refundable up to {t} before', { t: ahead(dp?.refund_min ?? 1440) })}
      </p>
    </form>
  );
}

/** One-line reservation fee state for lists. */
export function dpLine(b: Booking): string {
  const a = peso(b.dp_cents ?? 0);
  switch (b.dp_status) {
    case 'due': return t('{a} not sent yet', { a });
    case 'submitted': return t('{a} sent · desk checking', { a });
    case 'verified': return b.price_cents - (b.dp_cents ?? 0) > 0 ? t('{a} paid · {x} at desk', { a, x: peso(b.price_cents - (b.dp_cents ?? 0)) }) : t('{a} paid in full', { a });
    case 'refund_due': return t('{a} to refund', { a });
    case 'refunded': return t('{a} refunded', { a });
    case 'forfeited': return t('{a} kept (late cancel or no-show)', { a });
    case 'rejected': return t('Payment not found');
    default: return '';
  }
}
