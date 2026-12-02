import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, onAuthChange } from './api';
import { LOCALE, t } from './i18n';

export type Club = {
  id: string; name: string; timezone: string; currency: string;
  price_per_hour_cents: number; slot_minutes: number[]; granularity: number;
  public_window_days: number; member_window_days: number; cancel_cutoff_min: number;
  courts: { id: string; name: string }[];
  dp?: DpConfig;
  hours?: { weekday: number; opens: string; closes: string }[];
  address?: string; maps_url?: string; phone?: string;
};
export type DpConfig = {
  enabled: boolean; per_hour_cents: number; for_all: boolean; for_prime: boolean; min_minutes: number; for_strikes: boolean;
  pay_min: number; refund_min: number; gcash_name: string; gcash_number: string; qr: string;
};
export type DpStatus = 'none' | 'due' | 'submitted' | 'verified' | 'rejected' | 'refund_due' | 'refunded' | 'forfeited';
export type Occupied = { start: string; end: string; kind: string; held: boolean; mine: boolean; booking_id: string | null };
export type Availability = {
  closed: boolean; date: string; opens?: string; closes?: string; now: string; prime?: string[];
  courts: { id: string; name: string; occupied: Occupied[] }[];
};
export type Booking = {
  id: string; ref_code: string; status: string; court_id: string; court_name: string;
  start: string; end: string; price_cents: number; currency: string; paid_status: string;
  source: string; hold_expires_at: string | null; cancel_reason?: string | null;
  dp_cents?: number; dp_status?: DpStatus; dp_ref?: string | null; dp_at?: string | null; released_later?: number;
  pay_to?: { name: string; number: string; qr: string } | null;
  contact_id?: string; name?: string; email?: string; phone?: string; is_member?: boolean; strikes?: number;
  list_cents?: number | null; discount_code?: string | null; paid_method?: string | null; series_id?: string | null; package_hours?: number;
};
export type Me = {
  user_id: string | null; profile: boolean; role?: 'player' | 'staff' | 'owner';
  contact?: { id: string; name: string; email: string; phone: string | null; is_member: boolean; member_until: string | null; strikes: number; needs_consent: boolean; needs_details?: boolean; promo_opt_in?: boolean };
};

export const TZ = 'Asia/Manila';

export const peso = (cents: number) => '₱' + (cents / 100).toLocaleString(LOCALE, { maximumFractionDigits: 0 });

export const fmtTime = (iso: string | Date, tz = TZ) =>
  new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(iso));
export const fmtDay = (iso: string | Date, tz = TZ) =>
  new Intl.DateTimeFormat(LOCALE, { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz }).format(new Date(iso));
export const fmtDayLong = (iso: string | Date, tz = TZ) =>
  new Intl.DateTimeFormat(LOCALE, { weekday: 'long', month: 'long', day: 'numeric', timeZone: tz }).format(new Date(iso));

/** YYYY-MM-DD in the club's timezone, `days` from today. */
export function localDate(days = 0, tz = TZ): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(Date.now() + days * 86400e3));
}
/** ISO instant for a local date + HH:MM in Manila (UTC+8, no DST). */
export const manilaISO = (date: string, hm: string) => `${date}T${hm}:00+08:00`;

const ERR: Record<string, string> = {
  slot_taken: 'Just taken. Pick another time.',
  network: 'No connection. Check your signal and try again.',
  sign_in_required: 'Verify your email first.',
  verify_for_prime: 'Peak time: verify your email first.',
  one_hold_at_a_time: 'Finish your other booking first.',
  slow_down: 'Too many tries. Wait a few minutes.',
  outside_window: 'Not open for booking yet.',
  too_many_active: 'You already have 3 upcoming bookings.',
  daily_limit: 'Max 2 hours per day.',
  banned: 'Booking paused. Please see the desk.',
  members_only: 'Members only at this time.',
  hold_expired: 'Your hold ran out. Try again.',
  past_cutoff: 'Too close to start to change online.',
  closed: 'The club is closed then.',
  in_the_past: 'That time has passed.',
  bad_start: 'Pick a start on the hour.',
  bad_length: 'Pick 1 or 2 hours.',
  consent_required: 'Please accept the privacy notice.',
  staff_only: 'Staff only.',
  bad_code: 'Wrong or expired code.',
  send_failed: 'Could not send the code. Try again in a minute.',
  email_not_allowed: 'This email can’t get codes yet. Ask the desk.',
  not_found: 'No booking with that code.',
  not_yours: 'That booking is not yours.',
  cannot_cancel: 'This booking can’t be cancelled.',
  name_required: 'Name needed.',
  phone_required: 'Mobile number needed.',
  phone_bad: 'Use a PH mobile number, like 0917 123 4567.',
  cannot_check_in: 'This booking can’t be checked in.',
  not_in_review: 'Already reviewed.',
  cannot_move: 'Only upcoming bookings can be moved.',
  dp_pending_other: 'Pay the fee on your other booking first.',
  dp_ref_bad: 'Check the reference number on your receipt.',
  dp_ref_used: 'That reference was already used.',
  not_awaiting_dp: 'This booking isn’t waiting for a reservation fee.',
  nothing_to_refund: 'Already settled.',
  promo_empty: 'Add a subject and a message.',
  promo_too_soon: 'A promo just went out. Wait 10 minutes.',
  details_required: 'Add your name and mobile number.',
  owner_only: 'Owners only.',
  bad_method: 'Pick how they paid.',
  amount_bad: 'Enter an amount.',
  same_person: 'That’s the same person.',
  not_staff_account: 'Not a staff account.',
  bad_password: 'Wrong email or password.',
  no_account: 'No account with that email.',
  weak_password: 'Use at least 8 characters.',
  code_bad: 'That code doesn’t work.',
  code_too_late: 'Codes can only be added before paying.',
  no_package: 'No package hours left for this game.',
  out_of_stock: 'Out of stock.',
  contact_required: 'Pick the person first.',
  shift_open: 'Your shift is already open.',
  no_shift: 'Open a shift first.',
  email_bad: 'Check the email address.',
  cannot_demote_self: 'You can’t remove your own owner access.',
  waitlist_full: 'You’re waiting on 5 slots already.',
  slot_past: 'That time has passed.',
  bad_weeks: 'Pick 2 to 26 weeks.',
  nothing_free: 'None of those weeks are free.',
  stars_bad: 'Pick 1 to 5 stars.',
  bad_range: 'Pick a shorter period.',
  too_many: 'Up to 20 emails.',
  code_used: 'Code already exists.',
};
export const errText = (e: any) => (ERR[e?.code] ? t(ERR[e.code]) : t(navigator.onLine ? 'Something went wrong. Try again.' : 'You’re offline.'));

export const uuid = () => crypto.randomUUID();

/** Re-render when the auth session changes. */
export function useSession() {
  return useSyncExternalStore((cb) => onAuthChange(cb) as () => void, () => api.session(), () => null);
}

/** Generic async loader with loading/error state. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const reload = useCallback(async (quiet = false) => {
    const n = ++seq.current;
    if (!quiet) setLoading(true);
    try { const d = await fn(); if (n === seq.current) { setData(d); setError(null); } }
    catch (e) { if (n === seq.current) setError(e); }
    finally { if (n === seq.current) setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}

/** Poll every `ms` while the page is visible; refetch on focus (PLAN §6, Phase 1). */
export function usePoll(f: () => void, ms = 20000) {
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') f(); };
    const id = setInterval(tick, ms);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(id); window.removeEventListener('focus', tick); document.removeEventListener('visibilitychange', tick); };
  }, [f, ms]);
}

export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

export function useHash(): [string, (h: string) => void] {
  const [h, setH] = useState(() => location.hash.slice(1) || '/');
  useEffect(() => {
    const f = () => { setH(location.hash.slice(1) || '/'); window.scrollTo({ top: 0 }); };
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return [h, (n) => { location.hash = n; }];
}

export const STATUS_LABEL: Record<string, string> = {
  held: t('On hold'), awaiting_dp: t('Fee pending'), confirmed: t('Booked'), checked_in: t('Checked in'), completed: t('Played'),
  cancelled: t('Cancelled'), expired: t('Expired'), no_show: t('No-show'), needs_review: t('Review'),
};

/** "10am–9pm daily" from the club's opening hours (or per-day when they differ). */
export function hoursText(club: Club): string {
  const h = club.hours ?? [];
  if (!h.length) return '';
  const fmt = (hm: string) => fmtTime(manilaISO('2026-01-05', hm), club.timezone).replace(':00', '').replace(/\s/g, '').toLowerCase();
  const same = h.every((x) => x.opens === h[0].opens && x.closes === h[0].closes);
  const span = `${fmt(h[0].opens)} – ${fmt(h[0].closes)}`;
  return same && h.length === 7 ? span : span + '*';
}

export function downloadCSV(name: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const esc = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [keys.join(','), ...rows.map((r) => keys.map((k) => esc(r[k])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Quick-pick cancellation reasons (English keys, shown through t()). The field stays free text. */
export const REASONS = {
  player: ['Change of plans', 'Not enough players', 'Bad weather', 'Feeling unwell', 'Booked the wrong time', 'Found another slot'],
  club: ['Invalid reference number', 'Closed for maintenance', 'Bad weather', 'Private event', 'Customer asked to cancel', 'Double booking', 'No payment received'],
  fee: ['Invalid reference number', 'Amount does not match', 'No payment received', 'Reference already used'],
  void: ['Entered by mistake', 'Wrong court', 'Left early'],
};
