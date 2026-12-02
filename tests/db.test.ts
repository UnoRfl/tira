// Rules + guarantee tests on real Postgres (PGlite), PLAN.md §10.
// Calls run under SET ROLE anon/authenticated, so grants are exercised too.
import { describe, it, expect, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SHIM = read('../src/db/shim.sql');
const INIT = read('../supabase/migrations/20261117000001_init.sql');
const FIX = read('../supabase/migrations/20261117000003_helper_search_path.sql');
const FIX4 = read('../supabase/migrations/20261118000004_review_fixes.sql');
const FIX5 = read('../supabase/migrations/20261118000005_notification_sender.sql');
const FIX7 = read('../supabase/migrations/20261118000007_ip_from_proxy.sql');
const FIX8 = read('../supabase/migrations/20261120000008_guest_ip_mobile_nat.sql');
const FIX9 = read('../supabase/migrations/20261128000009_down_payment.sql');
const FIX10 = read('../supabase/migrations/20261128000010_owner_answers.sql');
const FIX12 = read('../supabase/migrations/20261128000012_history_reasons_promo.sql');
const FIX13 = read('../supabase/migrations/20261203000013_money_signin_merge.sql');
const FIX14 = read('../supabase/migrations/20261203000014_growth.sql');
const FIX15 = read('../supabase/migrations/20261203000015_club_basics.sql');
const CLUB_SET = read('../src/db/club-settings.sql');
const SEED = read('../supabase/seed.sql');

const CLUB = '00000000-0000-4000-8000-000000000001';
const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';

type Who = null | { sub: string; email: string };
let db: PGlite;

async function call<T = any>(who: Who, fn: string, args: Record<string, unknown>, ip = '203.0.113.7'): Promise<T> {
  const names = Object.keys(args);
  const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
  await db.exec(`reset role`);
  await db.query(`select set_config('request.jwt.claims', $1, false), set_config('request.headers', $2, false)`, [
    who ? JSON.stringify({ sub: who.sub, email: who.email, role: 'authenticated' }) : '',
    JSON.stringify({ 'x-forwarded-for': ip }),
  ]);
  await db.exec(`set role ${who ? 'authenticated' : 'anon'}`);
  try {
    const res = await db.query<{ r: T }>(sql, names.map((n) => args[n]));
    return res.rows[0].r;
  } finally {
    await db.exec(`reset role`);
  }
}

async function errOf(p: Promise<unknown>): Promise<string> {
  try { await p; return 'no error'; } catch (e: any) { return e.code === '23P01' ? '23P01' : e.message; }
}

async function user(email: string, role: 'player' | 'staff' | 'owner' = 'player'): Promise<Who> {
  const sub = randomUUID();
  await db.query(`insert into auth.users (id, email) values ($1, $2)`, [sub, email]);
  const who = { sub, email };
  await call(who, 'ensure_profile', { p_club: CLUB, p_name: email.split('@')[0], p_phone: '0917 123 4567', p_consent: true });
  if (role !== 'player') await db.query(`update public.profiles set role = $1 where id = $2`, [role, sub]);
  return who;
}

// Manila dates: d days from today, and the first weekday (Mon–Fri) within 1..3 days.
function manilaDate(d: number) {
  const t = new Date(Date.now() + 8 * 3600e3 + d * 86400e3);
  return t.toISOString().slice(0, 10);
}
function nextWeekday() {
  for (let d = 1; d <= 3; d++) {
    const day = new Date(manilaDate(d) + 'T12:00:00Z').getUTCDay();
    if (day >= 1 && day <= 5) return manilaDate(d);
  }
  throw new Error('no weekday');
}
const at = (date: string, hm: string) => `${date}T${hm}:00+08:00`;
const TOMORROW = nextWeekday(); // a weekday, so morning test slots never land on weekend prime time
const tok = () => 'device-' + randomUUID();

beforeEach(async () => {
  db = new PGlite({ extensions: { btree_gist } });
  await db.exec(SHIM);
  await db.exec(INIT);
  await db.exec(FIX);
  await db.exec(FIX4);
  await db.exec(FIX5);
  await db.exec(FIX7);
  await db.exec(FIX8);
  await db.exec(FIX9);
  await db.exec(FIX10);
  await db.exec(FIX12);
  await db.exec(FIX13);
  await db.exec(FIX14);
  await db.exec(FIX15);
  await db.exec(SEED);
});

describe('the one guarantee', () => {
  it('a hold blocks an overlapping hold on the same court (holds compete)', async () => {
    const a = await user('a@x.test'); const b = await user('b@x.test');
    await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(await errOf(call(b, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:30'), p_minutes: 60, p_client_request_id: randomUUID() }))).toBe('23P01');
    // other court is fine
    const ok = await call(b, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '13:30'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(ok.status).toBe('held');
  });

  it('half-open ranges: back-to-back slots do not clash', async () => {
    const a = await user('a@x.test'); const b = await user('b@x.test');
    await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    const r = await call(b, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '14:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(r.status).toBe('held');
  });

  it('a blackout blocks holds, and a hold blocks a blackout until resolved', async () => {
    const staff = await user('desk@x.test', 'staff'); const a = await user('a@x.test');
    await call(staff, 'apply_blackout', { p_club: CLUB, p_courts: [C1], p_start: at(TOMORROW, '15:00'), p_end: at(TOMORROW, '17:00'), p_reason: 'Resurfacing', p_resolutions: [] });
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '16:00'), p_minutes: 60, p_client_request_id: randomUUID() }))).toBe('23P01');

    const h = await call(a, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '15:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await call(a, 'confirm_booking', { p_booking: h.id });
    const plan = await call(staff, 'plan_blackout', { p_club: CLUB, p_courts: [C2], p_start: at(TOMORROW, '15:00'), p_end: at(TOMORROW, '16:00') });
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0].name).toBe('a');
    expect(await errOf(call(staff, 'apply_blackout', { p_club: CLUB, p_courts: [C2], p_start: at(TOMORROW, '15:00'), p_end: at(TOMORROW, '16:00'), p_reason: 'x', p_resolutions: [] }))).toBe('23P01');
    // resolve by moving it to 13:00 → applies, booking survives, player notified
    await call(staff, 'apply_blackout', { p_club: CLUB, p_courts: [C2], p_start: at(TOMORROW, '15:00'), p_end: at(TOMORROW, '16:00'), p_reason: 'x',
      p_resolutions: [{ booking_id: h.id, action: 'move', court_id: C2, start: at(TOMORROW, '13:00') }] });
    const mine = await call(a, 'my_bookings', {});
    expect(mine[0].status).toBe('confirmed');
    expect(new Date(mine[0].start).toISOString()).toBe(new Date(at(TOMORROW, '13:00')).toISOString());
    const n = await db.query(`select kind from public.notifications where kind = 'moved_by_club'`);
    expect(n.rows).toHaveLength(1);
  });

  it('a failed blackout leaves nothing behind (one transaction)', async () => {
    const staff = await user('desk@x.test', 'staff'); const a = await user('a@x.test');
    const h = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '15:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await call(a, 'confirm_booking', { p_booking: h.id });
    await errOf(call(staff, 'apply_blackout', { p_club: CLUB, p_courts: [C1, C2], p_start: at(TOMORROW, '14:00'), p_end: at(TOMORROW, '16:00'), p_reason: 'x', p_resolutions: [] }));
    const b = await db.query(`select count(*)::int n from public.blackouts`);
    expect((b.rows[0] as any).n).toBe(0);
  });
});

describe('server functions', () => {
  it('hold_slot is idempotent on client_request_id', async () => {
    const a = await user('a@x.test'); const rid = randomUUID();
    const r1 = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: rid });
    const r2 = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: rid });
    expect(r2.id).toBe(r1.id);
  });

  it('move by 30 min on the same court works (release first, then insert)', async () => {
    const staff = await user('desk@x.test', 'staff'); const a = await user('a@x.test');
    const h = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 90, p_client_request_id: randomUUID() });
    await call(a, 'confirm_booking', { p_booking: h.id });
    const m = await call(staff, 'move_booking', { p_booking: h.id, p_court: C1, p_start: at(TOMORROW, '13:30') });
    expect(new Date(m.start).toISOString()).toBe(new Date(at(TOMORROW, '13:30')).toISOString());
  });

  it('a failed move keeps the old slot', async () => {
    const staff = await user('desk@x.test', 'staff'); const a = await user('a@x.test'); const b = await user('b@x.test');
    const h = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await call(a, 'confirm_booking', { p_booking: h.id });
    await call(b, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(await errOf(call(staff, 'move_booking', { p_booking: h.id, p_court: C2, p_start: at(TOMORROW, '13:00') }))).toBe('23P01');
    const blocks = await db.query(`select status from public.court_blocks where ref_id = $1`, [h.id]);
    expect(blocks.rows).toEqual([{ status: 'active' }]);
  });

  it('expired holds are released lazily so the slot can be taken', async () => {
    const a = await user('a@x.test'); const b = await user('b@x.test');
    const h = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await db.query(`update public.court_blocks set hold_expires_at = now() - interval '1 second' where ref_id = $1`, [h.id]);
    const r = await call(b, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(r.status).toBe('held');
    expect(await errOf(call(a, 'confirm_booking', { p_booking: h.id }))).toBe('hold_expired');
  });

  it('price: ₱500 per court-hour, locked at hold time', async () => {
    const a = await user('a@x.test');
    const r = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 90, p_client_request_id: randomUUID() });
    expect(r.price_cents).toBe(75000);
  });

  it('rejects bad starts, lengths, closed hours and past slots', async () => {
    const a = await user('a@x.test'); const rid = () => randomUUID();
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:15'), p_minutes: 60, p_client_request_id: rid() }))).toBe('bad_start');
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 45, p_client_request_id: rid() }))).toBe('bad_length');
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '20:30'), p_minutes: 60, p_client_request_id: rid() }))).toBe('closed');
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '06:00'), p_minutes: 60, p_client_request_id: rid() }))).toBe('closed');
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(manilaDate(-1), '13:00'), p_minutes: 60, p_client_request_id: rid() }))).toBe('in_the_past');
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(manilaDate(5), '13:00'), p_minutes: 60, p_client_request_id: rid() }))).toBe('outside_window');
  });

  it('members book further ahead (rolling window 7 vs 3 days)', async () => {
    const staff = await user('desk@x.test', 'staff'); const a = await user('a@x.test');
    const me = await call(a, 'me', {});
    await call(staff, 'set_member', { p_contact: me.contact.id, p_until: manilaDate(60) });
    const r = await call(a, 'hold_slot', { p_court: C1, p_start: at(manilaDate(5), '13:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(r.status).toBe('held');
  });

  it('caps: max 3 active and 120 minutes per day', async () => {
    const a = await user('a@x.test');
    const h = async (court: string, t: string, m = 60, d = TOMORROW) => {
      const x = await call(a, 'hold_slot', { p_court: court, p_start: at(d, t), p_minutes: m, p_client_request_id: randomUUID() });
      return call(a, 'confirm_booking', { p_booking: x.id });
    };
    await h(C1, '08:00'); await h(C1, '09:00');
    expect(await errOf(h(C1, '10:00'))).toBe('daily_limit');
    const other = [manilaDate(1), manilaDate(2)].find((d) => d !== TOMORROW)!; // a different day (on Saturday, +2 is TOMORROW)
    await h(C1, '13:00', 60, other);
    expect(await errOf(h(C1, '14:00', 60, other))).toBe('too_many_active');
  });

  it('cancel cutoff applies to players, not staff', async () => {
    const staff = await user('desk@x.test', 'staff'); const a = await user('a@x.test');
    const today = manilaDate(0);
    // insert a confirmed booking starting in 1 hour (bypassing the window rules)
    const s = new Date(Math.ceil((Date.now() + 3600e3) / 1800e3) * 1800e3).toISOString();
    const me = await call(a, 'me', {});
    const b = await db.query<{ id: string }>(`insert into public.bookings (ref_code, club_id, contact_id, court_id, slot, status, price_cents, currency, client_request_id)
      values ('CUT001', $1, $2, $3, tstzrange($4::timestamptz, $4::timestamptz + interval '1 hour'), 'confirmed', 50000, 'PHP', gen_random_uuid()) returning id`, [CLUB, me.contact.id, C1, s]);
    const id = b.rows[0].id; void today;
    expect(await errOf(call(a, 'cancel_booking', { p_booking: id }))).toBe('past_cutoff');
    expect((await call(staff, 'cancel_booking', { p_booking: id })).status).toBe('cancelled');
  });

  it('no-shows: needs_review → staff confirm → strike → banned at 3', async () => {
    const staff = await user('desk@x.test', 'staff'); const a = await user('a@x.test');
    const me = await call(a, 'me', {});
    for (let i = 0; i < 3; i++) {
      const b = await db.query<{ id: string }>(`insert into public.bookings (ref_code, club_id, contact_id, court_id, slot, status, price_cents, currency, client_request_id)
        values ($5, $1, $2, $3, tstzrange(now() - interval '1 hour' - make_interval(hours => $4), now() - make_interval(hours => $4)), 'confirmed', 50000, 'PHP', gen_random_uuid()) returning id`,
        [CLUB, me.contact.id, C1, i * 2, 'NS000' + i]);
      await call(staff, 'desk_day', { p_club: CLUB, p_date: manilaDate(0) }); // sweeps
      const st = await db.query(`select status from public.bookings where id = $1`, [b.rows[0].id]);
      expect(st.rows[0]).toEqual({ status: 'needs_review' });
      await call(staff, 'review_booking', { p_booking: b.rows[0].id, p_no_show: true });
    }
    expect((await call(a, 'me', {})).contact.strikes).toBe(3);
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID() }))).toBe('banned');
  });

  it('desk booking for later is confirmed with the name on it (checked in only if it starts now)', async () => {
    const staff = await user('desk@x.test', 'staff');
    const r = await call(staff, 'walk_in', { p_court: C2, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_name: 'Walk In', p_phone: '0917', p_email: '', p_client_request_id: randomUUID() });
    expect(r.status).toBe('confirmed');
    expect(r.name).toBe('Walk In');
  });
});

describe('unverified guests (§5 fix 1.3)', () => {
  it('can hold a non-prime slot, 1 open hold per device (new pick replaces it), 2 per IP, 3-minute TTL', async () => {
    const t = tok();
    const r = await call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: t });
    const ttl = (new Date(r.hold_expires_at).getTime() - Date.now()) / 60e3;
    expect(ttl).toBeGreaterThan(2.5); expect(ttl).toBeLessThanOrEqual(3.01);
    const r2 = await call(null, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: t }, '198.51.100.1');
    expect(r2.status).toBe('held');
    const old = await db.query(`select status from public.bookings where id = $1`, [r.id]);
    expect((old.rows[0] as any).status).toBe('cancelled');
    // a second phone on the same IP may hold (shared mobile IP); a third may not
    expect((await call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '14:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() }, '198.51.100.1')).status).toBe('held');
    expect(await errOf(call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '15:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() }, '198.51.100.1'))).toBe('one_hold_at_a_time');
  });

  it('never holds prime slots', async () => {
    const wd = nextWeekday();
    expect(await errOf(call(null, 'hold_slot', { p_court: C1, p_start: at(wd, '18:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() }))).toBe('verify_for_prime');
  });

  it('8 guest holds per IP per 10 minutes', async () => {
    for (let i = 0; i < 8; i++) {
      const r = await call(null, 'hold_slot', { p_court: i < 4 ? C1 : C2, p_start: at(TOMORROW, `1${i % 4}:00`), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() });
      await db.query(`update public.court_blocks set hold_expires_at = now() - interval '1 s' where ref_id = $1`, [r.id]);
    }
    expect(await errOf(call(null, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '15:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() }))).toBe('slow_down');
  });

  it('a faked X-Forwarded-For prefix does not dodge the IP limits (proxy appends the real ip last)', async () => {
    for (let i = 0; i < 8; i++) {
      const r = await call(null, 'hold_slot', { p_court: i < 4 ? C1 : C2, p_start: at(TOMORROW, `1${i % 4}:00`), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() }, `10.0.0.${i}, 203.0.113.7`);
      await db.query(`update public.court_blocks set hold_expires_at = now() - interval '1 s' where ref_id = $1`, [r.id]);
    }
    expect(await errOf(call(null, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '15:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() }, '6.6.6.6, 203.0.113.7'))).toBe('slow_down');
  });

  it('attach after verification runs the rules and extends the hold', async () => {
    const t = tok();
    const h = await call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: t });
    const a = await user('a@x.test');
    expect(await errOf(call(a, 'attach_contact', { p_booking: h.id, p_device_token: tok() }))).toBe('not_yours');
    const r = await call(a, 'attach_contact', { p_booking: h.id, p_device_token: t });
    expect((new Date(r.hold_expires_at).getTime() - Date.now()) / 60e3).toBeGreaterThan(4.5);
    expect((await call(a, 'confirm_booking', { p_booking: h.id })).status).toBe('confirmed');
  });

  it('attach that fails the rules releases the hold', async () => {
    const a = await user('a@x.test');
    for (const t0 of ['08:00', '09:00']) {
      const x = await call(a, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, t0), p_minutes: 60, p_client_request_id: randomUUID() });
      await call(a, 'confirm_booking', { p_booking: x.id });
    }
    const t = tok();
    const h = await call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: t });
    const r = await call(a, 'attach_contact', { p_booking: h.id, p_device_token: t });
    expect(r.error).toBe('daily_limit');
    const av = await call(null, 'availability', { p_club: CLUB, p_date: TOMORROW });
    expect(av.courts[0].occupied).toHaveLength(0);
  });
});

describe('grants and privacy (§10)', () => {
  it('anon can read availability but never names', async () => {
    const a = await user('secret-name@x.test');
    await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    const av = await call(null, 'availability', { p_club: CLUB, p_date: TOMORROW });
    expect(av.courts[0].occupied).toHaveLength(1);
    expect(JSON.stringify(av)).not.toContain('secret');
  });

  it('anon cannot call writes beyond hold_slot, internal helpers, or read tables', async () => {
    expect(await errOf(call(null, 'confirm_booking', { p_booking: randomUUID() }))).toMatch(/permission denied/);
    expect(await errOf(call(null, 'sweep', {}))).toMatch(/permission denied/);
    expect(await errOf(call(null, '_cfg', { p_club: CLUB }))).toMatch(/permission denied/);
    await db.exec('set role anon');
    expect(await errOf(db.query('select * from public.contacts'))).toMatch(/permission denied/);
    await db.exec('reset role');
  });

  it('players cannot use desk functions', async () => {
    const a = await user('a@x.test');
    expect(await errOf(call(a, 'desk_day', { p_club: CLUB, p_date: TOMORROW }))).toBe('staff_only');
    expect(await errOf(call(a, 'set_member', { p_contact: randomUUID(), p_until: manilaDate(30) }))).toBe('staff_only');
  });

  it('first sign-in needs privacy consent', async () => {
    const sub = randomUUID();
    await db.query(`insert into auth.users (id, email) values ($1, 'new@x.test')`, [sub]);
    expect(await errOf(call({ sub, email: 'new@x.test' }, 'ensure_profile', { p_club: CLUB, p_name: 'New', p_phone: '09171234567' }))).toBe('consent_required');
  });
});

describe('review fixes (2026-11-18)', () => {
  it('window counts whole calendar days: the last public day is bookable all day, the next is not', async () => {
    const a = await user('a@x.test');
    const r = await call(a, 'hold_slot', { p_court: C1, p_start: at(manilaDate(3), '20:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(r.status).toBe('held');
    expect(await errOf(call(a, 'hold_slot', { p_court: C2, p_start: at(manilaDate(4), '12:00'), p_minutes: 60, p_client_request_id: randomUUID() }))).toBe('outside_window');
    expect(await errOf(call(null, 'hold_slot', { p_court: C2, p_start: at(manilaDate(4), '12:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() }))).toBe('outside_window');
  });

  it('a guest can release their own hold, and a new pick replaces the old hold', async () => {
    const t = tok();
    const h1 = await call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: t });
    const h2 = await call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '12:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: t });
    expect(h2.status).toBe('held');
    const s1 = await db.query(`select status from public.bookings where id = $1`, [h1.id]);
    expect((s1.rows[0] as any).status).toBe('cancelled');
    // someone else cannot release it; the owner can, and the slot is free again
    expect(await errOf(call(null, 'release_hold', { p_booking: h2.id, p_device_token: tok() }))).toBe('not_yours');
    await call(null, 'release_hold', { p_booking: h2.id, p_device_token: t });
    const b = await user('b@x.test');
    const r = await call(b, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '12:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(r.status).toBe('held');
  });

  it('two phones on one shared mobile IP can both hold; a third waits', async () => {
    await call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() });
    const b = await call(null, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() });
    expect(b.status).toBe('held');
    expect(await errOf(call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '12:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() }))).toBe('one_hold_at_a_time');
  });

  it('staff can void a walk-in; a later desk booking is confirmed, not checked in', async () => {
    const s = await user('s@x.test', 'staff');
    const w = await call(s, 'walk_in', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_name: 'Typo', p_phone: '', p_email: '', p_client_request_id: randomUUID() });
    expect(w.status).toBe('confirmed');
    await call(s, 'check_in', { p_booking: w.id, p_paid: false });
    const c = await call(s, 'cancel_booking', { p_booking: w.id });
    expect(c.status).toBe('cancelled');
    const a = await user('a@x.test');
    const r = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(r.status).toBe('held');
  });

  it('players still cannot cancel a checked-in booking; no profile = cannot cancel guest holds', async () => {
    const h = await call(null, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID(), p_device_token: tok() });
    const sub = randomUUID(); await db.query(`insert into auth.users (id, email) values ($1, 'np@x.test')`, [sub]);
    expect(await errOf(call({ sub, email: 'np@x.test' }, 'cancel_booking', { p_booking: h.id }))).toBe('not_yours');
  });

  it('desk actions on an unknown id say not_found', async () => {
    const s = await user('s@x.test', 'staff');
    expect(await errOf(call(s, 'check_in', { p_booking: randomUUID(), p_paid: true }))).toBe('not_found');
    expect(await errOf(call(s, 'review_booking', { p_booking: randomUUID(), p_no_show: true }))).toBe('not_found');
  });
});

describe('fallbacks: refresh / back mid-booking', () => {
  it('a player who left a hold behind can start a new one; the old one is dropped', async () => {
    const a = await user('a@x.test');
    const h1 = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    const h2 = await call(a, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '12:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(h2.status).toBe('held');
    const s = await db.query(`select status from public.bookings where id = $1`, [h1.id]);
    expect((s.rows[0] as any).status).toBe('cancelled');
    // confirmed bookings are never touched by a new hold
    await call(a, 'confirm_booking', { p_booking: h2.id });
    await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '14:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    const mine = await call(a, 'my_bookings', {});
    expect(mine.find((b: any) => b.id === h2.id).status).toBe('confirmed');
  });

  it('retrying the same request (double tap / network retry) returns the same hold, not a second one', async () => {
    const a = await user('a@x.test'); const rid = randomUUID();
    const x = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: rid });
    const y = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: rid });
    expect(y.id).toBe(x.id);
    await call(a, 'confirm_booking', { p_booking: x.id });
    const z = await call(a, 'confirm_booking', { p_booking: x.id });
    expect(z.status).toBe('confirmed');
  });
});

describe('email outbox sender', () => {
  const key = async () => ((await db.query(`select value from private.settings where key = 'notify_key'`)).rows[0] as any).value as string;
  async function confirmed(email: string) {
    const a = await user(email);
    const h = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await call(a, 'confirm_booking', { p_booking: h.id });
    return { a, h };
  }

  it('refuses a wrong or missing key, even for anon', async () => {
    await confirmed('a@x.test');
    expect(await errOf(call(null, 'claim_notifications', { p_key: 'nope', p_limit: 10 }))).toBe('bad_key');
    expect(await errOf(call(null, 'claim_notifications', { p_key: null, p_limit: 10 }))).toBe('bad_key');
    expect(await errOf(call(null, 'finish_notification', { p_key: 'nope', p_id: 1, p_error: null }))).toBe('bad_key');
    const a = await user('b@x.test');
    expect(await errOf(call(a, 'claim_notifications', { p_key: 'nope', p_limit: 10 }))).toBe('bad_key');
  });

  it('claims each email once, marks it sent, and retries a failure', async () => {
    const { h } = await confirmed('a@x.test');
    const k = await key();
    const first = await call(null, 'claim_notifications', { p_key: k, p_limit: 10 });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ kind: 'booking_confirmed', email: 'a@x.test', club: 'Tira' });
    expect(first[0].payload.ref_code).toBe(h.ref_code);
    // a second sender running at the same time gets nothing
    expect(await call(null, 'claim_notifications', { p_key: k, p_limit: 10 })).toHaveLength(0);
    // failure → offered again
    await call(null, 'finish_notification', { p_key: k, p_id: first[0].id, p_error: 'smtp down' });
    const again = await call(null, 'claim_notifications', { p_key: k, p_limit: 10 });
    expect(again.map((x: any) => x.id)).toEqual([first[0].id]);
    await call(null, 'finish_notification', { p_key: k, p_id: first[0].id, p_error: null });
    expect(await call(null, 'claim_notifications', { p_key: k, p_limit: 10 })).toHaveLength(0);
    const row = (await db.query(`select sent_at is not null as sent, attempts, last_error from public.notifications`)).rows[0] as any;
    expect(row).toMatchObject({ sent: true, attempts: 2, last_error: null });
  });

  it('cancel and club moves queue their own emails; walk-ins without email are closed, not sent', async () => {
    const { a, h } = await confirmed('a@x.test');
    await call(a, 'cancel_booking', { p_booking: h.id });
    const s = await user('s@x.test', 'staff');
    await call(s, 'walk_in', { p_court: C2, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_name: 'No Mail', p_phone: '', p_email: '', p_client_request_id: randomUUID() });
    await db.query(`insert into public.notifications (club_id, contact_id, kind) select club_id, id, 'cancelled_by_club' from public.contacts where name = 'No Mail'`);
    const got = await call(null, 'claim_notifications', { p_key: await key(), p_limit: 10 });
    expect(got.map((x: any) => x.kind)).toEqual(['booking_confirmed', 'cancelled']);
    const closed = (await db.query(`select last_error from public.notifications where last_error = 'no_email'`)).rows;
    expect(closed).toHaveLength(1);
  });
});

describe('down payment (GCash/Maya, desk confirms)', () => {
  const enableDp = (extra: Record<string, unknown> = {}) =>
    db.query(`update public.clubs set config = config || $1::jsonb`, [JSON.stringify({ dp_enabled: true, dp_gcash_name: 'Tira', dp_gcash_number: '0917 000 0000', ...extra })]);
  const hold = (who: Who, start: string, minutes = 90, court = C1) =>
    call(who, 'hold_slot', { p_court: court, p_start: at(TOMORROW, start), p_minutes: minutes, p_client_request_id: randomUUID() });
  const row = async (id: string) => (await db.query<any>(`select b.status, b.dp_status, b.dp_cents, b.dp_ref,
      (select string_agg(cb.status, ',') from public.court_blocks cb where cb.ref_id = b.id) as blk
    from public.bookings b where b.id = $1`, [id])).rows[0];
  const kinds = async (id: string) => (await db.query<{ kind: string }>(`select kind from public.notifications where booking_id = $1 order by id`, [id])).rows.map((r) => r.kind);

  it('is off until the club turns it on', async () => {
    const a = await user('a@x.test');
    const h = await hold(a, '13:00');
    expect(h.dp_cents).toBe(0);
    expect((await call(a, 'confirm_booking', { p_booking: h.id })).status).toBe('confirmed');
  });

  it('test mode: only listed testers pay the fee, and only they see the pay-to details', async () => {
    await db.query(`update public.clubs set config = config || $1::jsonb`, [JSON.stringify({
      dp_enabled: false, dp_testers: ['Tester@x.test'], dp_gcash_name: 'Private Name', dp_gcash_number: '0999 111 2222', dp_qr: 'data:image/png;base64,AAAA' })]);
    const t = await user('tester@x.test'); const a = await user('a@x.test');
    const info = await call(null, 'club_info', { p_club: CLUB });
    expect(info.dp).toMatchObject({ enabled: false, gcash_name: '', gcash_number: '', qr: '' });
    expect(JSON.stringify(info)).not.toContain('0999');
    const other = await hold(a, '13:00');
    expect(other.dp_cents).toBe(0);
    const mine = await hold(t, '16:00');
    expect(mine.dp_cents).toBe(37500);
    const r = await call(t, 'confirm_booking', { p_booking: mine.id });
    expect(r.status).toBe('awaiting_dp');
    expect(r.pay_to).toEqual({ name: 'Private Name', number: '0999 111 2222', qr: 'data:image/png;base64,AAAA' });
    const av = await call(null, 'availability', { p_club: CLUB, p_date: TOMORROW });
    expect(JSON.stringify(av)).not.toContain('0999');
  });

  it('off-peak hour books straight away; 90 min and peak need a DP, held 20 minutes', async () => {
    await enableDp();
    const a = await user('a@x.test'); const b = await user('b@x.test');
    const plain = await hold(a, '13:00', 60);
    expect(plain.dp_cents).toBe(0);
    expect((await call(a, 'confirm_booking', { p_booking: plain.id })).status).toBe('confirmed');
    const long = await hold(b, '14:00', 90);
    expect(long.dp_cents).toBe(37500); // 250 per hour x 1.5 h
    const r = await call(b, 'confirm_booking', { p_booking: long.id });
    expect(r).toMatchObject({ status: 'awaiting_dp', dp_status: 'due', dp_cents: 37500 });
    const left = (new Date(r.hold_expires_at).getTime() - Date.now()) / 60e3;
    expect(left).toBeGreaterThan(19); expect(left).toBeLessThanOrEqual(20);
    expect(await kinds(long.id)).toEqual(['dp_due']);
    const peak = await hold(a, '18:00', 60, C2);
    expect(peak.dp_cents).toBe(25000);
  });

  it('a strike means a DP even off-peak', async () => {
    await enableDp();
    const a = await user('a@x.test');
    await insertBooking(a, `now() - interval '2 hours'`, `now() - interval '1 hour'`, 'no_show');
    expect((await hold(a, '13:00', 60)).dp_cents).toBe(25000);
  });

  it('reference, then desk verifies: booked + email; a reference cannot be used twice', async () => {
    await enableDp();
    const a = await user('a@x.test'); const b = await user('b@x.test'); const staff = await user('s@x.test', 'staff');
    const h = await hold(a, '13:00');
    await call(a, 'confirm_booking', { p_booking: h.id });
    expect(await errOf(call(a, 'submit_dp', { p_booking: h.id, p_ref: '12' }))).toBe('dp_ref_bad');
    expect(await errOf(call(b, 'submit_dp', { p_booking: h.id, p_ref: '1234 567 890123' }))).toBe('not_yours');
    const s = await call(a, 'submit_dp', { p_booking: h.id, p_ref: '1234 567 890123' });
    expect(s).toMatchObject({ status: 'awaiting_dp', dp_status: 'submitted', dp_ref: '1234567890123', hold_expires_at: null });
    expect((await row(h.id)).blk).toBe('active'); // locked while the desk checks: no expiry
    const h2 = await hold(b, '16:00');
    await call(b, 'confirm_booking', { p_booking: h2.id });
    expect(await errOf(call(b, 'submit_dp', { p_booking: h2.id, p_ref: '1234567890123' }))).toBe('dp_ref_used');
    expect(await errOf(call(a, 'verify_dp', { p_booking: h.id }))).toBe('staff_only');
    const v = await call(staff, 'verify_dp', { p_booking: h.id });
    expect(v).toMatchObject({ status: 'confirmed', dp_status: 'verified', paid_status: 'unpaid' });
    expect(await kinds(h.id)).toEqual(['dp_due', 'receipt', 'booking_confirmed']);
    const day = await call(staff, 'desk_day', { p_club: CLUB, p_date: TOMORROW });
    expect(day.dp_queue.map((x: any) => x.id)).toEqual([h2.id]);
  });

  it('desk rejects a fake reference: slot freed, and it counts as a strike', async () => {
    await enableDp();
    const a = await user('a@x.test'); const b = await user('b@x.test'); const staff = await user('s@x.test', 'staff');
    const h = await hold(a, '13:00');
    await call(a, 'confirm_booking', { p_booking: h.id });
    await call(a, 'submit_dp', { p_booking: h.id, p_ref: '9999999999999' });
    const r = await call(staff, 'reject_dp', { p_booking: h.id });
    expect(r).toMatchObject({ status: 'cancelled', dp_status: 'rejected' });
    expect((await call(a, 'me', {})).contact.strikes).toBe(1);
    expect(await kinds(h.id)).toEqual(['dp_due', 'dp_rejected']);
    expect((await hold(b, '13:00')).status).toBe('held'); // slot is free again
  });

  it('no reference in time: the booking expires and the slot frees itself', async () => {
    await enableDp();
    const a = await user('a@x.test'); const b = await user('b@x.test'); const staff = await user('s@x.test', 'staff');
    const h = await hold(a, '13:00');
    await call(a, 'confirm_booking', { p_booking: h.id });
    await db.query(`update public.court_blocks set hold_expires_at = now() - interval '1 second' where ref_id = $1`, [h.id]);
    await call(staff, 'desk_day', { p_club: CLUB, p_date: TOMORROW }); // sweeps
    expect(await row(h.id)).toMatchObject({ status: 'expired', dp_status: 'none', blk: 'released' });
    expect(await errOf(call(a, 'submit_dp', { p_booking: h.id, p_ref: '1234567890123' }))).toBe('not_awaiting_dp');
    expect((await hold(b, '13:00')).status).toBe('held');
  });

  it('one unpaid DP at a time', async () => {
    await enableDp({ max_minutes_per_day: 600 });
    const a = await user('a@x.test');
    const h1 = await hold(a, '08:00');
    await call(a, 'confirm_booking', { p_booking: h1.id });
    const h2 = await hold(a, '13:00', 60, C2);
    expect(h2.dp_cents).toBe(0);
    expect((await call(a, 'confirm_booking', { p_booking: h2.id })).status).toBe('confirmed'); // no DP needed: fine
    await db.query(`update public.clubs set config = config || '{"dp_for_all": true}'`);
    const h3 = await hold(a, '16:00', 60, C2);
    expect(await errOf(call(a, 'confirm_booking', { p_booking: h3.id }))).toBe('dp_pending_other');
  });

  it('refunds: 24 h+ ahead refund due; later kept; the club cancelling refund due; desk settles', async () => {
    await enableDp();
    const a = await user('a@x.test'); const staff = await user('s@x.test', 'staff');
    const F = `date_bin('30 min', now(), timestamptz '2000-01-01')`;
    const early = await insertBooking(a, `${F} + interval '30 hours'`, `${F} + interval '31 hours'`, 'confirmed', 'verified');
    const late = await insertBooking(a, `${F} + interval '6 hours'`, `${F} + interval '7 hours'`, 'confirmed', 'verified');
    const club = await insertBooking(a, `${F} + interval '8 hours'`, `${F} + interval '9 hours'`, 'confirmed', 'verified');
    expect((await call(a, 'cancel_booking', { p_booking: early })).dp_status).toBe('refund_due');
    expect((await call(a, 'cancel_booking', { p_booking: late })).dp_status).toBe('forfeited');
    expect((await call(staff, 'cancel_booking', { p_booking: club })).dp_status).toBe('refund_due');
    const day = await call(staff, 'desk_day', { p_club: CLUB, p_date: TOMORROW });
    expect(day.refunds.map((x: any) => x.id).sort()).toEqual([early, club].sort());
    expect((await call(staff, 'settle_dp', { p_booking: early, p_outcome: 'refunded' })).dp_status).toBe('refunded');
    expect(await errOf(call(staff, 'settle_dp', { p_booking: early, p_outcome: 'refunded' }))).toBe('nothing_to_refund');
    expect(await errOf(call(a, 'settle_dp', { p_booking: club, p_outcome: 'refunded' }))).toBe('staff_only');
  });
});

describe('no-shows free the court', () => {
  const F = `date_bin('30 min', now(), timestamptz '2000-01-01')`; // now, rounded down to the half hour
  const Y = `((now() at time zone 'Asia/Manila')::date - 1)`;      // yesterday in Manila
  const yAt = (hm: string) => `(${Y} + time '${hm}') at time zone 'Asia/Manila'`;
  const st = async (id: string) => (await db.query<any>(`select status from public.bookings where id = $1`, [id])).rows[0].status;

  it('marking a no-show cuts the court time back to now, keeps the DP, emails a strike notice', async () => {
    const a = await user('a@x.test'); const staff = await user('s@x.test', 'staff');
    const id = await insertBooking(a, `${F} - interval '30 minutes'`, `${F} + interval '60 minutes'`, 'needs_review', 'verified');
    const r = await call(staff, 'review_booking', { p_booking: id, p_no_show: true });
    expect(r).toMatchObject({ status: 'no_show', dp_status: 'forfeited' });
    const blk = (await db.query<any>(`select status, upper(slot) = ${F} as cut from public.court_blocks where ref_id = $1`, [id])).rows[0];
    expect(blk).toEqual({ status: 'active', cut: true }); // the played-out part stays, the rest is free
    const busy = (await db.query<any>(`select count(*)::int n from public.court_blocks where court_id = $1 and status in ('held','active')
      and slot && tstzrange(${F}, ${F} + interval '60 minutes')`, [C1])).rows[0].n;
    expect(busy).toBe(0);
    const n = (await db.query<any>(`select payload->>'strikes' s from public.notifications where booking_id = $1 and kind = 'no_show'`, [id])).rows[0];
    expect(n.s).toBe('1');
  });

  it('the later bookings that day are released too, unless the desk says keep them', async () => {
    const a = await user('a@x.test'); const staff = await user('s@x.test', 'staff');
    const first = await insertBooking(a, yAt('13:00'), yAt('14:00'), 'needs_review');
    const second = await insertBooking(a, yAt('14:00'), yAt('15:00'), 'confirmed');
    const r = await call(staff, 'review_booking', { p_booking: first, p_no_show: true });
    expect(r.released_later).toBe(1);
    const s = (await db.query<any>(`select status, (select status from public.court_blocks where ref_id = b.id) blk from public.bookings b where id = $1`, [second])).rows[0];
    expect(s).toEqual({ status: 'cancelled', blk: 'released' });
    expect((await call(a, 'me', {})).contact.strikes).toBe(1); // one strike, not two
    const keep1 = await insertBooking(a, yAt('16:00'), yAt('17:00'), 'needs_review');
    const keep2 = await insertBooking(a, yAt('17:00'), yAt('18:00'), 'confirmed');
    expect((await call(staff, 'review_booking', { p_booking: keep1, p_no_show: true, p_release_later: false })).released_later).toBe(0);
    expect(await st(keep2)).toBe('confirmed');
  });

  it('staff can also cancel a booking nobody turned up for', async () => {
    const a = await user('a@x.test'); const staff = await user('s@x.test', 'staff');
    const id = await insertBooking(a, `${F} - interval '30 minutes'`, `${F} + interval '30 minutes'`, 'needs_review');
    expect(await errOf(call(a, 'cancel_booking', { p_booking: id }))).toBe('cannot_cancel');
    expect((await call(staff, 'cancel_booking', { p_booking: id })).status).toBe('cancelled');
  });

  it('a no-show nobody reviews is recorded automatically 12 h after it ends', async () => {
    const a = await user('a@x.test'); const staff = await user('s@x.test', 'staff');
    const old = await insertBooking(a, `now() - interval '14 hours'`, `now() - interval '13 hours'`, 'needs_review');
    const recent = await insertBooking(a, `now() - interval '3 hours'`, `now() - interval '2 hours'`, 'needs_review');
    await call(staff, 'desk_day', { p_club: CLUB, p_date: manilaDate(0) }); // sweeps
    expect(await st(old)).toBe('no_show');
    expect(await st(recent)).toBe('needs_review');
    await db.query(`update public.clubs set config = config || '{"no_show_auto_hours": 0}'`);
    await db.query(`update public.bookings set slot = tstzrange(now() - interval '30 hours', now() - interval '29 hours') where id = $1`, [recent]);
    await call(staff, 'desk_day', { p_club: CLUB, p_date: manilaDate(0) });
    expect(await st(recent)).toBe('needs_review'); // 0 = off
  });
});

// a booking written straight into the table, for times the rules would not let a player hold
async function insertBooking(who: Who, from: string, to: string, status: string, dp = 'none') {
  const me = await call(who, 'me', {});
  const r = await db.query<{ id: string }>(`insert into public.bookings (ref_code, club_id, contact_id, court_id, slot, status, price_cents, currency, client_request_id, dp_cents, dp_status)
    values (upper(substr(md5(random()::text), 1, 6)), $1, $2, $3, tstzrange((${from}), (${to})), $4, 50000, 'PHP', gen_random_uuid(), $5, $6) returning id`,
    [CLUB, me.contact.id, C1, status, dp === 'none' ? 0 : 25000, dp]);
  await db.query(`insert into public.court_blocks (club_id, court_id, slot, kind, status, ref_id)
    select club_id, court_id, slot, 'booking', 'active', id from public.bookings where id = $1`, [r.rows[0].id]);
  return r.rows[0].id;
}

describe('owner answers (2026-11-28)', () => {
  const newUser = async (email: string) => {
    const sub = randomUUID();
    await db.query(`insert into auth.users (id, email) values ($1, $2)`, [sub, email]);
    return { sub, email };
  };

  it('sign-in needs only the email; name + PH mobile are asked before a booking is confirmed', async () => {
    const u = await newUser('p@x.test');
    const me0 = await call(u, 'ensure_profile', { p_club: CLUB, p_name: '', p_consent: true });
    expect(me0.profile).toBe(true);
    expect(me0.contact.needs_details).toBe(true);
    const h = await call(u, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(await errOf(call(u, 'confirm_booking', { p_booking: h.id }))).toBe('details_required');
    expect(await errOf(call(u, 'ensure_profile', { p_club: CLUB, p_name: 'Pia', p_phone: '12345', p_consent: true }))).toBe('phone_bad');
    const me = await call(u, 'ensure_profile', { p_club: CLUB, p_name: 'Pia', p_phone: '+63 917 123 4567', p_consent: true });
    expect(me.contact.phone).toBe('09171234567');
    expect(me.contact.needs_details).toBe(false);
    expect((await call(u, 'confirm_booking', { p_booking: h.id })).status).toBe('confirmed');
  });

  it('an older account without a phone is asked for one, and can add it', async () => {
    const u = await user('old@x.test');
    await db.query(`update public.contacts set phone = null where email = 'old@x.test'`);
    expect((await call(u, 'me', {})).contact.needs_details).toBe(true);
    const me = await call(u, 'ensure_profile', { p_club: CLUB, p_name: '', p_phone: '0998 765 4321' });
    expect(me.contact.phone).toBe('09987654321');
    expect(me.contact.needs_details).toBe(false);
  });

  it('club info carries hours and address; settings make whole-hour bookings from 10:00', async () => {
    await db.exec(CLUB_SET);
    const c = await call(null, 'club_info', {});
    expect(c.slot_minutes).toEqual([60, 120]);
    expect(c.address).toContain('Las Piñas');
    expect(c.hours[0]).toEqual({ weekday: 0, opens: '10:00', closes: '21:00' });
    const a = await user('a@x.test');
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:30'), p_minutes: 60, p_client_request_id: randomUUID() }))).toBe('bad_start');
    expect(await errOf(call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '09:00'), p_minutes: 60, p_client_request_id: randomUUID() }))).toBe('closed');
  });

  it('reminders: one 3 h before the game, none for a last-minute booking; one before the refund deadline', async () => {
    const a = await user('a@x.test');
    const soon = await insertBooking(a, `now() + interval '1 hour'`, `now() + interval '2 hours'`, 'confirmed');
    await db.query(`update public.bookings set created_at = now() - interval '1 day' where id = $1`, [soon]);
    const lastMinute = await insertBooking(a, `now() + interval '2 hours'`, `now() + interval '3 hours'`, 'confirmed');
    const later = await insertBooking(a, `now() + interval '30 hours'`, `now() + interval '31 hours'`, 'confirmed', 'verified');
    await db.query(`update public.bookings set created_at = now() - interval '2 days', dp_at = now() - interval '2 days' where id = $1`, [later]);
    // refund deadline with a 24 h window = 6 h from now → inside the 12 h reminder window
    const q = async () => (await db.query<{ r: any }>(`select public.queue_reminders() as r`)).rows[0].r;
    expect(await q()).toEqual({ reminder: 1, refund_deadline: 1 });
    expect(await q()).toEqual({ reminder: 0, refund_deadline: 0 }); // never twice
    const kinds = (await db.query<{ booking_id: string; kind: string }>(`select booking_id, kind from public.notifications order by id`)).rows;
    expect(kinds).toEqual([{ booking_id: soon, kind: 'reminder' }, { booking_id: later, kind: 'refund_deadline' }]);
    expect(kinds.some((k) => k.booking_id === lastMinute)).toBe(false);
  });
});

describe('history, reasons, promos (000012)', () => {
  it('cancel keeps an optional reason; the desk history shows hold, confirm and cancel with it', async () => {
    const a = await user('a@x.test'); const staff = await user('s@x.test', 'staff');
    const h = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '13:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await call(a, 'confirm_booking', { p_booking: h.id });
    const c = await call(staff, 'cancel_booking', { p_booking: h.id, p_reason: '  Court repairs  ' });
    expect(c.cancel_reason).toBe('Court repairs');
    const n = (await db.query<{ kind: string; payload: any }>(`select kind, payload from public.notifications where booking_id = $1 and kind like 'cancel%'`, [h.id])).rows[0];
    expect(n.kind).toBe('cancelled_by_club');
    expect(n.payload.reason).toBe('Court repairs');
    const log = await call(staff, 'desk_log', { p_club: CLUB, p_from: manilaDate(-1), p_to: manilaDate(1) });
    const acts = log.filter((r: any) => r.ref_code === h.ref_code).map((r: any) => r.action);
    expect(acts).toEqual(expect.arrayContaining(['hold', 'confirm', 'cancel']));
    expect(log.find((r: any) => r.action === 'cancel').detail.reason).toBe('Court repairs');
    expect(log.some((r: any) => r.action === 'sign_up')).toBe(true);
    expect(await errOf(call(a, 'desk_log', { p_club: CLUB, p_from: manilaDate(-1), p_to: manilaDate(1) }))).toContain('staff_only');
    // no reason is fine too
    const h2 = await call(a, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '15:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect((await call(a, 'cancel_booking', { p_booking: h2.id })).cancel_reason).toBeNull();
  });

  it('promo opt-in is per player; only staff can queue, only opted-in people get it', async () => {
    const a = await user('a@x.test'); const b = await user('b@x.test'); const staff = await user('s@x.test', 'staff');
    expect((await call(a, 'set_promo', { p_opt_in: true })).contact.promo_opt_in).toBe(true);
    expect(await errOf(call(a, 'queue_promo', { p_club: CLUB, p_subject: 'Hi', p_body: 'Sale' }))).toContain('staff_only');
    expect(await call(staff, 'promo_audience', { p_club: CLUB })).toBe(1);
    expect(await call(staff, 'queue_promo', { p_club: CLUB, p_subject: 'Hi', p_body: 'Open play Friday' })).toEqual({ queued: 1 });
    expect(await errOf(call(staff, 'queue_promo', { p_club: CLUB, p_subject: 'Hi', p_body: 'Again' }))).toBe('promo_too_soon');
    const rows = (await db.query<{ contact_id: string }>(`select contact_id from public.notifications where kind = 'promo'`)).rows;
    expect(rows.length).toBe(1);
    void b;
  });
});

describe('money, merging (000013)', () => {
  it('owners see money in by court/method; staff cannot; expenses and gear count as money out', async () => {
    const owner = await user('boss@x.test', 'owner');
    const desk = await user('desk2@x.test', 'staff');
    const p = await user('pay@x.test');
    const today = manilaDate(0);
    const w = await call(desk, 'walk_in', { p_court: C2, p_start: at(TOMORROW, '11:00'), p_minutes: 60, p_name: 'Walk', p_phone: '', p_email: '', p_client_request_id: randomUUID() });
    await call(desk, 'check_in', { p_booking: w.id, p_paid: true, p_method: 'gcash' });
    expect(await errOf(call(desk, 'check_in', { p_booking: w.id, p_paid: true, p_method: 'crypto' }))).toBe('bad_method');
    expect(await errOf(call(desk, 'finance_overview', { p_club: CLUB, p_from: today, p_to: today }))).toBe('owner_only');
    expect(await errOf(call(p, 'save_expense', { p_club: CLUB, p_spent_on: today, p_category: 'supplies', p_label: 'Balls', p_amount_cents: 120000 }))).toBe('owner_only');
    await call(owner, 'save_expense', { p_club: CLUB, p_spent_on: today, p_category: 'supplies', p_label: 'Balls', p_amount_cents: 120000 });
    await call(owner, 'save_equipment', { p_club: CLUB, p_id: null, p_name: 'Net', p_qty: 2, p_cost_cents: 2400000, p_bought_on: today, p_life_months: 24 });
    const f = await call(owner, 'finance_overview', { p_club: CLUB, p_from: today, p_to: today });
    expect(f.totals.in).toBe(w.price_cents);
    expect(f.totals.expenses).toBe(120000);
    expect(f.totals.equipment).toBe(2400000);
    expect(f.totals.net).toBe(w.price_cents - 120000 - 2400000);
    expect(f.by_method).toEqual([{ method: 'gcash', cents: w.price_cents }]);
    expect(f.by_court[0].court).toBe('Court 2');
    expect(f.gear.monthly).toBe(100000);
    expect(f.months.length).toBe(24);
    const led = await call(owner, 'money_ledger', { p_club: CLUB, p_from: today, p_to: today });
    expect(led.map((x: any) => x.kind).sort()).toEqual(['court', 'equipment', 'expense']);
    const dc = await call(owner, 'daily_close_report', { p_club: CLUB, p_day: today });
    expect(dc.expected_cash).toBe(-120000);
    const r = await call(owner, 'record_daily_close', { p_club: CLUB, p_day: today, p_counted_cents: 0, p_note: '' });
    expect(r.expected).toBe(-120000);
  });

  it('two accounts with one phone show as same_phone and merge into one person', async () => {
    const desk = await user('desk3@x.test', 'staff');
    const a = await user('jr1@x.test');
    const b = await user('jr2@x.test');
    const ha = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await call(a, 'confirm_booking', { p_booking: ha.id });
    const hb = await call(b, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await call(b, 'confirm_booking', { p_booking: hb.id });
    const list = await call(desk, 'search_contacts', { p_club: CLUB, p_q: 'jr' });
    const ca = list.find((x: any) => x.email === 'jr1@x.test'), cb = list.find((x: any) => x.email === 'jr2@x.test');
    expect(ca.same_phone).toContain(cb.id);
    expect(await errOf(call(a, 'merge_contacts', { p_keep: ca.id, p_drop: cb.id }))).toBe('staff_only');
    const m = await call(desk, 'merge_contacts', { p_keep: ca.id, p_drop: cb.id });
    expect(m.moved).toBe(1);
    expect((await call(b, 'me', {})).contact.id).toBe(ca.id);
    expect((await call(b, 'my_bookings', {})).length).toBe(2);
  });
});

describe('growth (000014)', () => {
  it('owners see players, retention and the booking funnel; staff cannot', async () => {
    const owner = await user('boss4@x.test', 'owner');
    const desk = await user('desk4@x.test', 'staff');
    const a = await user('ga@x.test'); const b = await user('gb@x.test');
    const cid = async (w: Who) => (await db.query<{ c: string }>(`select contact_id c from public.profiles where id = $1`, [w!.sub])).rows[0].c;
    const [ca, cb] = [await cid(a), await cid(b)];
    // a: first game 70 days ago, again 50 days ago (back within 30) and 5 days ago; b: one game 5 days ago; plus a no-show + a cancel
    let n = 0;
    const game = async (c: string, daysAgo: number, status: string, created = 2) => db.query(
      `insert into public.bookings (ref_code, club_id, contact_id, court_id, slot, status, price_cents, currency, client_request_id, source, created_at)
       values ($1, $2, $3, $4, tstzrange(now() - make_interval(days => $5), now() - make_interval(days => $5) + interval '1 hour'), $6, 50000, 'PHP', gen_random_uuid(), 'online',
               now() - make_interval(days => $5) - make_interval(days => $7))`,
      ['G' + ++n, CLUB, c, C1, daysAgo, status, created]);
    await game(ca, 70, 'completed'); await game(ca, 50, 'completed'); await game(ca, 5, 'completed');
    await game(cb, 5, 'completed', 0); await game(cb, 3, 'no_show'); await game(cb, 2, 'cancelled', 8);
    const from = manilaDate(-90), to = manilaDate(0);
    expect(await errOf(call(desk, 'growth_overview', { p_club: CLUB, p_from: from, p_to: to }))).toBe('owner_only');
    const g = await call(owner, 'growth_overview', { p_club: CLUB, p_from: from, p_to: to });
    expect(g.months.length).toBe(12);
    expect(g.players.active).toBe(2);
    expect(g.players.repeat).toBe(1);
    expect(g.players.new).toBe(2);
    expect(g.players.back30_base).toBe(1);
    expect(g.players.back30).toBe(1);
    expect(g.players.lifetime_games).toBe(4);
    expect(g.range.started).toBe(6);
    expect(g.range.played).toBe(4);
    expect(g.range.no_show).toBe(1);
    expect(g.range.cancelled).toBe(1);
    expect(g.range.lead.d7).toBe(1);
    const sumMonths = (k: string) => g.months.reduce((s: number, m: any) => s + m[k], 0);
    expect(sumMonths('games')).toBe(4);
    expect(sumMonths('new_players')).toBe(2);
    expect(sumMonths('no_shows')).toBe(1);
  });
});

describe('club basics (000015)', () => {
  const key = async () => ((await db.query(`select value from private.settings where key = 'notify_key'`)).rows[0] as any).value as string;
  const notes = async (kind: string) => (await db.query<any>(`select * from public.notifications where kind = $1 order by id`, [kind])).rows;
  const cid = async (w: Who) => (await db.query<{ c: string }>(`select contact_id c from public.profiles where id = $1`, [w!.sub])).rows[0].c;

  it('a package sale is money in once; paying a game from it takes hours, not money, and receipts go out', async () => {
    const owner = await user('o5@x.test', 'owner'); const desk = await user('d5@x.test', 'staff'); const p = await user('p5@x.test');
    const pk = await call(owner, 'save_package', { p_club: CLUB, p_id: null, p_name: '10 hours', p_hours: 10, p_price_cents: 450000, p_valid_days: 90 });
    expect(await errOf(call(desk, 'save_package', { p_club: CLUB, p_id: null, p_name: 'x', p_hours: 1, p_price_cents: 1, p_valid_days: 9 }))).toBe('owner_only');
    const s = await call(desk, 'record_sale', { p_club: CLUB, p_kind: 'package', p_ref: pk.id, p_qty: 1, p_contact: await cid(p), p_method: 'gcash' });
    expect(s.amount_cents).toBe(450000);
    const h = await call(p, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await call(p, 'confirm_booking', { p_booking: h.id });
    const ci = await call(desk, 'check_in', { p_booking: h.id, p_paid: true, p_method: 'package' });
    expect(ci.paid_method).toBe('package');
    expect((await call(p, 'contact_wallet', { p_contact: await cid(p) })).packages[0].hours_left).toBe(9);
    const today = manilaDate(0), tmr = manilaDate(1);
    const f = await call(owner, 'finance_overview', { p_club: CLUB, p_from: today, p_to: tmr });
    expect(f.totals.in).toBe(450000);
    const r = await notes('receipt');
    expect(r.length).toBe(1);
    expect(r[0].payload.receipt_no).toBe('TR-000001');
    // shop sale with stock
    const pr = await call(owner, 'save_product', { p_club: CLUB, p_id: null, p_name: 'Ball', p_kind: 'shop', p_price_cents: 15000, p_stock: 2 });
    await call(desk, 'record_sale', { p_club: CLUB, p_kind: 'shop', p_ref: pr.id, p_qty: 2, p_contact: null, p_method: 'cash' });
    expect(await errOf(call(desk, 'record_sale', { p_club: CLUB, p_kind: 'shop', p_ref: pr.id, p_qty: 1, p_contact: null, p_method: 'cash' }))).toBe('out_of_stock');
    // membership extends member_until
    await call(owner, 'set_membership_price', { p_club: CLUB, p_month_cents: 100000 });
    const m = await call(desk, 'record_sale', { p_club: CLUB, p_kind: 'membership', p_ref: '3', p_qty: 1, p_contact: await cid(p), p_method: 'cash' });
    expect(m.amount_cents).toBe(300000);
    expect((await call(p, 'contact_wallet', { p_contact: await cid(p) })).is_member).toBe(true);
  });

  it('discount codes lower the price, respect dates and max uses', async () => {
    const owner = await user('o6@x.test', 'owner'); const p = await user('p6@x.test'); const q = await user('q6@x.test');
    await call(owner, 'save_discount', { p_club: CLUB, p_id: null, p_code: 'opening20', p_kind: 'percent', p_value: 20, p_starts: null, p_ends: null, p_max_uses: 1, p_active: true, p_note: '' });
    const h = await call(p, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(await errOf(call(p, 'apply_code', { p_booking: h.id, p_code: 'NOPE' }))).toBe('code_bad');
    const b = await call(p, 'apply_code', { p_booking: h.id, p_code: 'Opening20' });
    expect(b.price_cents).toBe(Math.round(h.price_cents * 0.8));
    expect(b.discount_code).toBe('OPENING20');
    await call(p, 'confirm_booking', { p_booking: h.id });
    const h2 = await call(q, 'hold_slot', { p_court: C2, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    expect(await errOf(call(q, 'apply_code', { p_booking: h2.id, p_code: 'OPENING20' }))).toBe('code_bad');
    const list = await call(owner, 'list_discounts', { p_club: CLUB });
    expect(list[0].uses).toBe(1);
    expect(list[0].given_cents).toBe(h.price_cents - b.price_cents);
  });

  it('owners invite staff by email; a shift expects the float plus cash taken, and alerts when off', async () => {
    const owner = await user('o7@x.test', 'owner');
    expect((await call(owner, 'set_staff', { p_club: CLUB, p_email: 'new7@x.test', p_role: 'staff' })).pending).toBe(true);
    const s = await user('new7@x.test');
    expect((await call(s, 'me', {})).role).toBe('staff');
    await call(s, 'open_shift', { p_club: CLUB, p_opening_cents: 100000 });
    expect(await errOf(call(s, 'open_shift', { p_club: CLUB, p_opening_cents: 0 }))).toBe('shift_open');
    const w = await call(s, 'walk_in', { p_court: C2, p_start: at(TOMORROW, '11:00'), p_minutes: 60, p_name: 'Walk', p_phone: '', p_email: '', p_client_request_id: randomUUID() });
    await call(s, 'check_in', { p_booking: w.id, p_paid: true, p_method: 'cash' });
    const ms = await call(s, 'my_shift', { p_club: CLUB });
    expect(ms.expected).toBe(100000 + w.price_cents);
    const c = await call(s, 'close_shift', { p_club: CLUB, p_counted_cents: 100000, p_note: '' });
    expect(c.diff).toBe(-w.price_cents);
    const al = await notes('alert');
    expect(al.length).toBe(1);
    expect(al[0].payload.title).toContain('short');
    expect((await call(owner, 'list_staff', { p_club: CLUB })).shifts.length).toBe(1);
  });

  it('waitlisted players are told when the slot frees, once', async () => {
    const a = await user('a8@x.test'); const b = await user('b8@x.test');
    const h = await call(a, 'hold_slot', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_client_request_id: randomUUID() });
    await call(a, 'confirm_booking', { p_booking: h.id });
    await call(b, 'join_waitlist', { p_club: CLUB, p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60 });
    expect((await call(b, 'my_waitlist', {})).length).toBe(1);
    await call(a, 'cancel_booking', { p_booking: h.id, p_reason: null });
    const n = await notes('waitlist_open');
    expect(n.length).toBe(1);
    expect(n[0].payload.court_name).toBe('Court 1');
    expect((await call(b, 'my_waitlist', {}))[0].notified).toBe(true);
  });

  it('repeating bookings skip clashes and can be stopped', async () => {
    const desk = await user('d9@x.test', 'staff'); const a = await user('a9@x.test');
    const wk2 = new Date(new Date(at(TOMORROW, '10:00')).getTime() + 7 * 86400e3).toISOString();
    await call(desk, 'walk_in', { p_court: C1, p_start: wk2, p_minutes: 60, p_name: 'Other', p_phone: '', p_email: '', p_client_request_id: randomUUID() });
    void a;
    const plan = await call(desk, 'plan_series', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_weeks: 3 });
    expect(plan.map((x: any) => x.ok)).toEqual([true, false, true]);
    const s = await call(desk, 'create_series', { p_court: C1, p_start: at(TOMORROW, '10:00'), p_minutes: 60, p_weeks: 3, p_name: 'Tuesday group', p_phone: '', p_email: '' });
    expect([s.made, s.skipped]).toEqual([2, 1]);
    expect((await call(desk, 'cancel_series', { p_series: s.series_id, p_reason: '' })).cancelled).toBe(2);
  });

  it('ratings: one link per game, anyone with the token can rate; owners see the average', async () => {
    const owner = await user('o10@x.test', 'owner'); const p = await user('p10@x.test');
    await db.query(
      `insert into public.bookings (ref_code, club_id, contact_id, court_id, slot, status, price_cents, currency, client_request_id)
       values ('RT1', $1, $2, $3, tstzrange(now() - interval '3 hours', now() - interval '2 hours'), 'completed', 50000, 'PHP', gen_random_uuid())`,
      [CLUB, await cid(p), C1]);
    await db.query(`select public.queue_followups()`); await db.query(`select public.queue_followups()`);
    const r = await notes('rate');
    expect(r.length).toBe(1);
    const token = r[0].payload.token;
    expect((await call(null, 'feedback_info', { p_token: token })).ref_code).toBe('RT1');
    expect(await errOf(call(null, 'submit_feedback', { p_token: token, p_stars: 9, p_comment: '' }))).toBe('stars_bad');
    await call(null, 'submit_feedback', { p_token: token, p_stars: 4, p_comment: 'Nice nets' });
    const fs = await call(owner, 'feedback_summary', { p_club: CLUB, p_from: manilaDate(-1), p_to: manilaDate(0) });
    expect(Number(fs.avg)).toBe(4);
    expect(fs.recent[0].comment).toBe('Nice nets');
  });

  it('reports go to owners + report emails; report_data needs the key; health alerts fire', async () => {
    const owner = await user('o11@x.test', 'owner');
    await call(owner, 'set_report_settings', { p_club: CLUB, p_emails: ['Investor@Fund.test', 'bad', 'o11@x.test'], p_alert_till_cents: 20000 });
    const q = await call(owner, 'send_report_now', { p_club: CLUB, p_from: manilaDate(-7), p_to: manilaDate(-1) });
    expect(q.queued).toBe(2);
    const claimed = await call(null, 'claim_notifications', { p_key: await key(), p_limit: 20 });
    expect(claimed.filter((x: any) => x.kind === 'report').map((x: any) => x.email).sort()).toEqual(['investor@fund.test', 'o11@x.test']);
    expect(await errOf(call(null, 'report_data', { p_key: 'nope', p_club: CLUB, p_from: manilaDate(-7), p_to: manilaDate(-1) }))).toBe('bad_key');
    const rd = await call(null, 'report_data', { p_key: await key(), p_club: CLUB, p_from: manilaDate(-7), p_to: manilaDate(-1) });
    expect(rd.finance.totals).toBeTruthy();
    expect(rd.growth.months.length).toBe(12);
    // after report_data, a plain call is still not an owner
    const desk = await user('d11@x.test', 'staff');
    expect(await errOf(call(desk, 'finance_overview', { p_club: CLUB, p_from: manilaDate(0), p_to: manilaDate(0) }))).toBe('owner_only');
    await db.query(`select public.report_health('backup', false, 'pg_dump failed')`);
    await db.query(`insert into public.health_checks (club_id, name, ok, at) values ($1, 'site', false, now() - interval '5 minutes')`, [CLUB]);
    await db.query(`select public.report_health('site', false, 'HTTP 503')`);
    await db.query(`select public.check_alerts()`); await db.query(`select public.check_alerts()`);
    const keys = (await notes('alert')).map((x: any) => x.payload.key).sort();
    expect(keys).toEqual(['backup_stale', 'site_down']);
    const changes = await call(owner, 'money_changes', { p_club: CLUB, p_from: manilaDate(0), p_to: manilaDate(0) });
    expect(changes.some((x: any) => x.action === 'report_emails')).toBe(true);
  });
});
