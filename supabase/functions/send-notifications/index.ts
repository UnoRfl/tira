// Drains public.notifications and emails each one (booked / cancelled / moved / reservation fee / no-show / promo).
// Woken every minute by pg_cron (migration 000006) with the private notify key in the body.
// Holds no database key: it calls claim/finish_notification with the public publishable key,
// and those refuse to work without the notify key. Gmail SMTP over 465 (25/587 are blocked on Edge).
// Secrets (set by hand in the dashboard): GMAIL_USER, GMAIL_APP_PASSWORD; optional SEMAPHORE_API_KEY (+ SEMAPHORE_SENDER) turns on SMS.
// Reports (weekly / monthly / "send now") carry the Excel workbook built by ../_shared/workbook.ts.
import nodemailer from 'npm:nodemailer@6.9.16';
import ExcelJS from 'npm:exceljs@4.4.0';
import { buildWorkbook, reportFileName } from '../_shared/workbook.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? 'https://bloavrswkwhfrotpsswq.supabase.co';
const PUBLIC_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? 'sb_publishable_e-ywTqlKIjKu6f8xx8cZHQ_AHfPIdO2';
const SITE = 'https://unorfl.github.io/tira/';
const GMAIL_USER = Deno.env.get('GMAIL_USER');
const GMAIL_PASS = Deno.env.get('GMAIL_APP_PASSWORD');
const SMS_KEY = Deno.env.get('SEMAPHORE_API_KEY');
const SMS_SENDER = Deno.env.get('SEMAPHORE_SENDER');

type Note = {
  id: number; kind: string; email: string; name: string | null; phone?: string | null; club: string; club_id: string; timezone: string;
  payload: {
    token?: string; title?: string; key?: string; to?: string; period?: string;
    receipt_no?: string; label?: string; amount_cents?: number; method?: string; at?: string;
    ref_code: string; court_name: string; start: string; end: string; price_cents: number; currency: string; from?: any;
    dp_cents?: number; dp_status?: string; gcash_name?: string; gcash_number?: string; pay_by?: string; strikes?: number; limit?: number; refund_by?: string;
    reason?: string; subject?: string; body?: string;
  };
};

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: PUBLIC_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${fn} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function when(n: Note, iso: string) {
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-PH', { timeZone: n.timezone, weekday: 'long', month: 'long', day: 'numeric' });
  const t = (x: Date) => x.toLocaleTimeString('en-PH', { timeZone: n.timezone, hour: 'numeric', minute: '2-digit' });
  return { day, time: t(d), end: n.payload.end ? t(new Date(n.payload.end)) : '' };
}

const D = `'Big Shoulders Display','Arial Narrow','Roboto Condensed',Impact,sans-serif`;
const B = `'Inter Tight','Segoe UI',Helvetica,Arial,sans-serif`;

/** Promo: same black card and volt button as the booking emails, no ticket. Only sent to opted-in contacts. */
function composePromo(n: Note) {
  const subject = (n.payload.subject ?? '').slice(0, 120);
  const body = (n.payload.body ?? '').slice(0, 2000);
  if (!subject || !body) return null;
  const paras = body.split(/\n{2,}/).map((x) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#c9cac2;">${esc(x).replace(/\n/g, '<br>')}</p>`).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light only">
<link href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@800;900&family=Inter+Tight:wght@500;700&display=swap" rel="stylesheet"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#eeeadf;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eeeadf;"><tr><td align="center" style="padding:36px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
<tr><td style="padding:0 2px 16px;font-family:${D};font-size:30px;line-height:1;font-weight:900;letter-spacing:0.5px;color:#0a0b09;">TIRA<span style="display:inline-block;width:9px;height:9px;border-radius:9px;background:#c8f169;vertical-align:top;margin:-3px 0 0 3px;"></span></td></tr>
<tr><td bgcolor="#0a0b09" style="background:#0a0b09;padding:32px 28px 30px;font-family:${B};color:#f4f1e8;">
<h1 style="margin:0 0 22px;font-family:${D};font-size:40px;line-height:0.95;font-weight:900;text-transform:uppercase;letter-spacing:0.3px;color:#f4f1e8;">${esc(subject)}</h1>
${paras}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px;"><tr><td bgcolor="#c8f169" style="background:#c8f169;">
<a href="${SITE}" style="display:inline-block;padding:15px 22px;font-family:${B};font-size:13px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#0a0b09;text-decoration:none;">Book a court &rarr;</a></td></tr></table>
</td></tr>
<tr><td style="padding:18px 2px 0;font-family:${B};font-size:12px;line-height:1.5;color:#5e6058;">You asked for Tira news. To stop, untick promos in <a href="${SITE}#/me" style="color:#5e6058;">My bookings</a> or reply STOP.</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${subject}\n\n${body}\n\nBook a court: ${SITE}\n\nTo stop these, untick promos in My bookings (${SITE}#/me) or reply STOP.`;
  return { subject, html, text };
}

type Mail = { subject: string; html: string; text: string; attachments?: { filename: string; content: Uint8Array; contentType: string }[] };
const pesoAmt = (c: number) => `₱${((c ?? 0) / 100).toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** Black card, headline, paragraphs, optional rows table and button: everything that isn't a booking ticket. */
function card(subject: string, title: string, paras: string[], opts: { rows?: [string, string][]; button?: { label: string; href: string }; extra?: string; foot?: string } = {}): Mail {
  const p = paras.map((x) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#c9cac2;">${esc(x)}</p>`).join('');
  const rows = opts.rows?.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px;border-top:1px solid #33362f;">${opts.rows.map(([k, v]) =>
    `<tr><td style="padding:10px 0;border-bottom:1px solid #33362f;font-size:14px;color:#a7a99f;">${esc(k)}</td><td align="right" style="padding:10px 0;border-bottom:1px solid #33362f;font-size:14px;font-weight:700;color:#f4f1e8;">${esc(v)}</td></tr>`).join('')}</table>` : '';
  const btn = opts.button ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px;"><tr><td bgcolor="#c8f169" style="background:#c8f169;">
<a href="${opts.button.href}" style="display:inline-block;padding:15px 22px;font-family:${B};font-size:13px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#0a0b09;text-decoration:none;">${esc(opts.button.label)} &rarr;</a></td></tr></table>` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light only">
<link href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@800;900&family=Inter+Tight:wght@500;700&display=swap" rel="stylesheet"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#eeeadf;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eeeadf;"><tr><td align="center" style="padding:36px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td style="padding:0 2px 16px;font-family:${D};font-size:30px;line-height:1;font-weight:900;letter-spacing:0.5px;color:#0a0b09;">TIRA<span style="display:inline-block;width:9px;height:9px;border-radius:9px;background:#c8f169;vertical-align:top;margin:-3px 0 0 3px;"></span></td></tr>
<tr><td bgcolor="#0a0b09" style="background:#0a0b09;padding:32px 28px 30px;font-family:${B};color:#f4f1e8;">
<h1 style="margin:0 0 22px;font-family:${D};font-size:40px;line-height:0.95;font-weight:900;text-transform:uppercase;letter-spacing:0.3px;color:#f4f1e8;">${esc(title)}</h1>
${p}${rows}${opts.extra ?? ''}${btn}
</td></tr>
<tr><td style="padding:18px 2px 0;font-family:${B};font-size:12px;line-height:1.5;color:#5e6058;">${esc(opts.foot ?? 'KM 19, 316 Real St., Talon Uno, Las Piñas City · Reply to reach the desk')}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [title, '', ...paras, ...(opts.rows ?? []).map(([k, v]) => `${k}: ${v}`), opts.button ? `\n${opts.button.label}: ${opts.button.href}` : ''].join('\n');
  return { subject, html, text };
}

const METHOD_NAME: Record<string, string> = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', bank: 'Bank transfer', card: 'Card', other: 'Other' };

async function composeOther(n: Note, key: string): Promise<Mail | null> {
  const p = n.payload as any;
  if (n.kind === 'receipt') {
    const at = new Date(p.at ?? Date.now()).toLocaleString('en-PH', { timeZone: n.timezone, dateStyle: 'long', timeStyle: 'short' });
    const rows: [string, string][] = [['Receipt no.', p.receipt_no], ['Date', at], ['For', p.label + (p.ref_code ? ` · booking ${p.ref_code}` : '')]];
    if (p.court_name && p.start) rows.push(['Game', `${p.court_name}, ${when(n, p.start).day} ${when(n, p.start).time}`]);
    rows.push(['Paid by', METHOD_NAME[p.method] ?? p.method], ['Amount', pesoAmt(p.amount_cents)]);
    return card(`Receipt ${p.receipt_no}: ${pesoAmt(p.amount_cents)} to ${n.club}`, 'Payment received',
      [`Thanks${n.name ? ', ' + n.name.split(' ')[0] : ''}. Here is your receipt.`],
      { rows, foot: 'Acknowledgement receipt from the club, not a BIR official receipt; ask the desk if you need one. KM 19, 316 Real St., Talon Uno, Las Piñas City.' });
  }
  if (n.kind === 'waitlist_open') {
    const w = when(n, p.start);
    return card(`A court opened up: ${w.day} ${w.time}`, 'A court just opened up',
      [`${p.court_name} is free on ${w.day}, ${w.time}${w.end ? ' – ' + w.end : ''}, the time you were waiting for. First to book gets it.`],
      { button: { label: 'Book it now', href: SITE } });
  }
  if (n.kind === 'rate') {
    const w = when(n, p.start);
    const stars = [1, 2, 3, 4, 5].map((s) => `<a href="${SITE}#/rate/${p.token}?s=${s}" style="display:inline-block;margin:0 6px 8px 0;padding:10px 12px;background:#1b1d19;color:#c8f169;font-size:20px;line-height:1;text-decoration:none;">${'★'.repeat(s)}</a>`).join('');
    return card(`How was your game on ${w.day}?`, 'How was your game?',
      [`${p.court_name}, ${w.day} at ${w.time}. Tap a rating. It takes two seconds and helps the club.`],
      { extra: `<div style="margin:0 0 6px;">${stars}</div>` });
  }
  if (n.kind === 'alert') {
    return card(`Tira alert: ${p.title}`, p.title ?? 'Alert', [p.body ?? ''], { button: { label: 'Open the desk', href: `${SITE}#/desk` }, foot: 'You get these as a Tira owner.' });
  }
  if (n.kind === 'report') {
    const d = await rpc<any>('report_data', { p_key: key, p_club: n.club_id, p_from: p.from, p_to: p.to });
    const f = d.finance, g = d.growth;
    const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
    const chg = (a: number, b: number) => (b ? ` (${a >= b ? '+' : ''}${Math.round(((a - b) / Math.abs(b)) * 100)}% vs before)` : '');
    const range = `${new Date(p.from + 'T12:00:00Z').toLocaleDateString('en-PH', { month: 'short', day: 'numeric', timeZone: 'UTC' })} – ${new Date(p.to + 'T12:00:00Z').toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}`;
    const rows: [string, string][] = [
      ['Money in', pesoAmt(f.totals.in) + chg(f.totals.in, f.prev.in)], ['Money out', pesoAmt(f.totals.out)], ['Net', pesoAmt(f.totals.net) + chg(f.totals.net, f.prev.net)],
      ['Courts used', `${pct(f.play.hours, f.play.open_hours)} (${f.play.hours} of ${f.play.open_hours} h)`], ['Games played', String(f.play.bookings)],
      ['Players', `${g.players.active} (${g.players.new} new)`], ['No-shows', pct(g.range.no_show, g.range.confirmed)],
    ];
    if (d.feedback?.count) rows.push(['Rating', `${Number(d.feedback.avg).toFixed(1)} / 5 (${d.feedback.count})`]);
    rows.push(['Booked ahead', pesoAmt(f.open.ahead)]);
    const bytes = await buildWorkbook(ExcelJS, d);
    const m = card(`${p.title ?? 'Report'}: ${range} · ${pesoAmt(f.totals.in)} in`, p.title ?? 'Report',
      [`${d.club.name}, ${range}. The full report is attached as an Excel file.`],
      { rows, button: { label: 'Open Money', href: `${SITE}#/desk` }, foot: 'Sent by Tira to the club owners and the report emails they set.' });
    m.attachments = [{ filename: reportFileName(d), content: bytes, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }];
    return m;
  }
  return null;
}

/** SMS where timing matters. Semaphore, PH numbers; off unless SEMAPHORE_API_KEY is set. */
async function sms(n: Note) {
  if (!SMS_KEY || !n.phone || !['reminder', 'waitlist_open'].includes(n.kind)) return;
  const p = n.payload as any; const w = when(n, p.start);
  const text = n.kind === 'reminder'
    ? `${n.club}: see you today at ${w.time}, ${p.court_name}. Code ${p.ref_code}. Can't make it? Cancel at ${SITE}#/me`
    : `${n.club}: ${p.court_name} just opened up ${w.day} ${w.time}. First to book gets it: ${SITE}`;
  const body = new URLSearchParams({ apikey: SMS_KEY, number: n.phone.replace(/\D/g, ''), message: text.slice(0, 300), ...(SMS_SENDER ? { sendername: SMS_SENDER } : {}) });
  await fetch('https://api.semaphore.co/api/v4/messages', { method: 'POST', body }).catch(() => {});
}

function compose(n: Note) {
  if (n.kind === 'promo') return composePromo(n);
  if (['receipt', 'waitlist_open', 'rate', 'alert', 'report'].includes(n.kind)) return null;
  const p = n.payload;
  const why = p.reason ? ` Reason: ${p.reason}.`.replace(/\.\.$/, '.') : '';
  const w = when(n, p.start);
  const peso = (c: number) => `₱${(c / 100).toLocaleString('en-PH')}`;
  const price = p.price_cents ? peso(p.price_cents) : '';
  const dp = p.dp_cents ? peso(p.dp_cents) : '';
  const balanceCents = p.dp_cents ? p.price_cents - p.dp_cents : p.price_cents;
  const balance = peso(balanceCents);
  const refundBy = p.refund_by ? `${when(n, p.refund_by).day}, ${when(n, p.refund_by).time}` : '';
  const payBy = p.pay_by ? new Date(p.pay_by).toLocaleTimeString('en-PH', { timeZone: n.timezone, hour: 'numeric', minute: '2-digit' }) : '';
  const dpAfterCancel = p.dp_status === 'refund_due' ? ` We'll send back your ${dp} reservation fee.`
    : p.dp_status === 'forfeited' ? ` Your ${dp} payment is kept, since it was cancelled after the refund deadline.` : '';
  const copy: Record<string, { tag: string; subject: string; title: string; line: string; pill: 'go' | 'note' | 'off' }> = {
    booking_confirmed: { tag: 'Booked', subject: `Booked: ${p.court_name}, ${w.day} ${w.time}`, title: 'Your court is booked',
      line: p.dp_status === 'verified'
        ? (balanceCents > 0 ? `Reservation fee of ${dp} received. Pay the other ${balance} at the club. Show this code at the desk.` : `Payment of ${dp} received, paid in full. Show this code at the desk.`) + ' Cancel at least 2 days before to get it back.'
        : 'Show this code at the desk when you arrive. Pay at the club.', pill: 'go' },
    reminder: { tag: 'Reminder', subject: `Today: ${p.court_name} at ${w.time}`, title: 'See you on court soon',
      line: (p.dp_status === 'verified' && balanceCents <= 0 ? 'You’re paid in full.' : `Pay ${balance} at the desk.`) + ' Show this code when you arrive. Can’t make it? Cancel in My bookings so someone else can play.', pill: 'go' },
    refund_deadline: { tag: 'Refund deadline', subject: `Last chance to cancel with a refund: ${w.day} ${w.time}`, title: 'Last chance for a refund',
      line: `Can’t make it? Cancel in My bookings before ${refundBy} and we’ll send back your ${dp}. After that, it can’t be refunded.`, pill: 'note' },
    cancelled: { tag: 'Cancelled', subject: `Cancelled: ${p.court_name}, ${w.day} ${w.time}`, title: 'Your booking is cancelled', line: 'The court is free for someone else now.' + why + dpAfterCancel + ' Book again any time.', pill: 'off' },
    cancelled_by_club: { tag: 'Cancelled by the club', subject: `The club cancelled your booking (${w.day})`, title: 'The club cancelled your booking', line: 'Sorry about this.' + why + dpAfterCancel + ' Book another time or ask at the desk.', pill: 'off' },
    dp_due: { tag: 'Reservation fee', subject: `Pay your ${dp} reservation fee: ${p.court_name}, ${w.day} ${w.time}`, title: 'Pay your reservation fee',
      line: `Send ${dp} by GCash${p.gcash_number ? ` to ${p.gcash_number}${p.gcash_name ? ` (${p.gcash_name})` : ''}` : ''}${payBy ? ` before ${payBy}` : ''}, then type the reference number in My bookings. The desk confirms it.`, pill: 'note' },
    dp_rejected: { tag: 'Fee not found', subject: `We couldn't find your reservation fee (${w.day})`, title: "We couldn't find your reservation fee",
      line: (why ? why.trim() + ' ' : '') + 'The court has been freed. If you did pay, reply to this email with your receipt and the desk will sort it out.', pill: 'off' },
    no_show: { tag: 'Missed booking', subject: `Missed booking: ${p.court_name}, ${w.day}`, title: 'We missed you',
      line: `This counts as a no-show${p.strikes ? ` (${p.strikes} of ${p.limit ?? 3})` : ''}.${p.dp_status === 'forfeited' ? ` Your ${dp} reservation fee is kept.` : ''} At ${p.limit ?? 3}, online booking pauses. If this is a mistake, reply to this email.`, pill: 'off' },
    released_no_show: { tag: 'Released', subject: `Your later booking was released (${w.day} ${w.time})`, title: 'Your later booking was released',
      line: 'You missed your earlier court today, so this one was freed for other players.', pill: 'off' },
    moved_by_club: { tag: 'Moved', subject: `Your booking moved: ${p.court_name}, ${w.day} ${w.time}`, title: 'The club moved your booking', line: p.from?.start ? `It was ${when(n, p.from.start).day}, ${when(n, p.from.start).time}. Here is the new time.` : 'Here is the new time.', pill: 'go' },
  };
  const c = copy[n.kind];
  if (!c) return null;
  const range = `${w.time}${w.end ? ' – ' + w.end : ''}`;
  // Ticket tone: volt for good news, bone for "action needed", charcoal for cancelled / missed.
  const tone = ({
    go: { bg: '#c8f169', img: 'linear-gradient(150deg,#e4ff9a 0%,#c8f169 45%,#5be38a 100%)', ink: '#0a0b09', sub: '#2a3a10', rule: 'rgba(10,11,9,0.35)' },
    note: { bg: '#f4f1e8', img: 'linear-gradient(150deg,#ffffff 0%,#e9e5d8 100%)', ink: '#0a0b09', sub: '#4c4e47', rule: 'rgba(10,11,9,0.3)' },
    off: { bg: '#1b1d19', img: 'none', ink: '#f4f1e8', sub: '#a7a99f', rule: '#33362f' },
  } as const)[c.pill];
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light">
<link href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@800;900&family=Inter+Tight:wght@500;700&display=swap" rel="stylesheet"><title>${esc(c.subject)}</title></head>
<body style="margin:0;padding:0;background:#eeeadf;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(c.title)} · ${esc(w.day)}, ${esc(range)} · ${esc(p.court_name)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eeeadf;"><tr><td align="center" style="padding:36px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
<tr><td style="padding:0 2px 16px;font-family:${D};font-size:30px;line-height:1;font-weight:900;letter-spacing:0.5px;color:#0a0b09;">TIRA<span style="display:inline-block;width:9px;height:9px;border-radius:9px;background:#c8f169;vertical-align:top;margin:-3px 0 0 3px;"></span></td></tr>
<tr><td bgcolor="#0a0b09" style="background:#0a0b09;padding:32px 28px 30px;font-family:${B};color:#f4f1e8;">
<h1 style="margin:0 0 24px;font-family:${D};font-size:44px;line-height:0.95;font-weight:900;text-transform:uppercase;letter-spacing:0.3px;color:#f4f1e8;">${esc(c.title)}</h1>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${tone.bg}" style="background-color:${tone.bg};background-image:${tone.img};padding:20px 22px 18px;color:${tone.ink};">
<div style="font-family:${D};font-size:54px;line-height:0.9;font-weight:900;letter-spacing:3px;color:${tone.ink};">${esc(p.ref_code)}</div>
<div style="border-top:1.5px dashed ${tone.rule};margin:16px 0 12px;font-size:0;line-height:0;">&nbsp;</div>
<div style="font-family:${D};font-size:24px;line-height:1.1;font-weight:800;text-transform:uppercase;color:${tone.ink};white-space:nowrap;">${esc(range)}</div>
<div style="font-size:14px;line-height:1.5;font-weight:500;color:${tone.sub};margin-top:4px;">${esc(p.court_name)} · ${esc(w.day)}${price ? ' · ' + price : ''}</div>
</td></tr></table>
<p style="margin:22px 0 0;font-size:15px;line-height:1.55;color:#c9cac2;">${esc(c.line)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;"><tr><td bgcolor="#c8f169" style="background:#c8f169;">
<a href="${SITE}#/me" style="display:inline-block;padding:15px 22px;font-family:${B};font-size:13px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#0a0b09;text-decoration:none;">My bookings &rarr;</a></td></tr></table>
</td></tr>
<tr><td style="padding:18px 2px 0;font-family:${B};font-size:12px;line-height:1.5;color:#5e6058;">KM 19, 316 Real St., Talon Uno, Las Piñas City · Reply to reach the desk</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${c.title}

${w.day}, ${range} · ${p.court_name}
Code: ${p.ref_code}${price ? ' · ' + price : ''}

${c.line}

My bookings: ${SITE}#/me`;
  return { subject: c.subject, html, text };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });
  const { key } = await req.json().catch(() => ({ key: null }));
  if (typeof key !== 'string' || key.length < 32) return new Response('bad_key', { status: 403 });
  // Without SMTP secrets, leave the outbox untouched so nothing burns its 5 tries.
  if (!GMAIL_USER || !GMAIL_PASS) return Response.json({ sent: 0, skipped: 'smtp_not_configured' });

  let notes: Note[];
  try { notes = await rpc<Note[]>('claim_notifications', { p_key: key, p_limit: 20 }); }
  catch (e) { return new Response(String(e), { status: 403 }); }
  if (!notes.length) return Response.json({ sent: 0 });

  const mail = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: GMAIL_USER, pass: GMAIL_PASS } });
  let sent = 0, failed = 0;
  for (const n of notes) {
    try {
      const m: Mail | null = compose(n) ?? await composeOther(n, key);
      if (m) await mail.sendMail({ from: { name: n.club || 'Tira', address: GMAIL_USER }, to: n.email, subject: m.subject, html: m.html, text: m.text,
                                   attachments: m.attachments?.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })) });
      await sms(n);
      await rpc('finish_notification', { p_key: key, p_id: n.id, p_error: null });
      sent++;
    } catch (e) {
      failed++;
      await rpc('finish_notification', { p_key: key, p_id: n.id, p_error: String(e) }).catch(() => {});
    }
  }
  return Response.json({ sent, failed });
});
