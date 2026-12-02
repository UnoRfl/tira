// One API, two backends:
//  - live: Supabase (when VITE_SUPABASE_URL is set) — RPC + email OTP codes
//  - demo: the same SQL migration running in the browser via PGlite; codes shown on screen
import type { PGlite } from '@electric-sql/pglite';

export type Session = { email: string; sub: string } | null;

export class ApiError extends Error {
  constructor(public code: string, message?: string) { super(message ?? code); }
}

export interface Backend {
  mode: 'demo' | 'live';
  rpc<T = any>(fn: string, args?: Record<string, unknown>): Promise<T>;
  session(): Session;
  /** create: false = existing accounts only (staff sign-in) */
  sendCode(email: string, create?: boolean): Promise<{ demoCode?: string }>;
  signInPassword(email: string, password: string): Promise<void>;
  setPassword(password: string): Promise<void>;
  /** quick sign-in providers turned on for this project (Supabase Auth → Providers) */
  providers(): Promise<{ google: boolean }>;
  signInGoogle(): Promise<void>;
  verifyCode(email: string, code: string): Promise<void>;
  signOut(): Promise<void>;
  reset?(): Promise<void>;
}

const listeners = new Set<() => void>();
export const onAuthChange = (f: () => void) => { listeners.add(f); return () => listeners.delete(f); };
const emitAuth = () => listeners.forEach((f) => f());

function normalize(e: any): ApiError {
  // weak signal: the request never reached the server (the phone may still say it's online)
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(String(e?.message ?? e))) return new ApiError('network');
  const code = e?.code === '23P01' ? 'slot_taken' : e?.code === '42501' && /staff_only/.test(e?.message) ? 'staff_only' : (e?.message || 'error');
  return new ApiError(code.split('\n')[0]);
}

export function deviceToken(): string {
  try {
    let t = localStorage.getItem('device_token');
    if (!t) {
      t = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('device_token', t);
    }
    return t;
  } catch {
    return 'ephemeral-' + crypto.randomUUID();
  }
}

const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('tira:' + s))), (b) => b.toString(16).padStart(2, '0')).join('');

// ───────────── demo backend (PGlite) ─────────────

function demoBackend(): Backend {
  let dbp: Promise<PGlite> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const codes = new Map<string, string>();
  let sess: Session = null;
  try { sess = JSON.parse(localStorage.getItem('demo_session') || 'null'); } catch { /* none */ }

  async function open(fresh = false): Promise<PGlite> {
    const [{ PGlite }, { btree_gist }, shim, init, fix, fix4, fix7, fix8, fix9, fix10, fix12, fix13, fix14, fix15, seed, demo, demoDp, clubSet, demoMoney, demoGrowth, demoBasics] = await Promise.all([
      import('@electric-sql/pglite'),
      import('@electric-sql/pglite/contrib/btree_gist'),
      import('./db/shim.sql?raw'),
      import('../supabase/migrations/20261117000001_init.sql?raw'),
      import('../supabase/migrations/20261117000003_helper_search_path.sql?raw'),
      import('../supabase/migrations/20261118000004_review_fixes.sql?raw'),
      import('../supabase/migrations/20261118000007_ip_from_proxy.sql?raw'),
      import('../supabase/migrations/20261120000008_guest_ip_mobile_nat.sql?raw'),
      import('../supabase/migrations/20261128000009_down_payment.sql?raw'),
      import('../supabase/migrations/20261128000010_owner_answers.sql?raw'),
      import('../supabase/migrations/20261128000012_history_reasons_promo.sql?raw'),
      import('../supabase/migrations/20261203000013_money_signin_merge.sql?raw'),
      import('../supabase/migrations/20261203000014_growth.sql?raw'),
      import('../supabase/migrations/20261203000015_club_basics.sql?raw'),
      import('../supabase/seed.sql?raw'),
      import('./db/demo-seed.sql?raw'),
      import('./db/demo-dp.sql?raw'),
      import('./db/club-settings.sql?raw'),
      import('./db/demo-money.sql?raw'),
      import('./db/demo-growth.sql?raw'),
      import('./db/demo-basics.sql?raw'),
    ]);
    const name = 'idb://court-booking-demo';
    if (fresh) await new Promise((r) => { const q = indexedDB.deleteDatabase('/pglite/court-booking-demo'); q.onsuccess = q.onerror = q.onblocked = r; });
    let db: PGlite;
    try { db = await PGlite.create(name, { extensions: { btree_gist } }); }
    catch { db = await PGlite.create({ extensions: { btree_gist } }); }
    const has = await db.query(`select to_regclass('public.bookings') is not null as ok`);
    if (!(has.rows[0] as any).ok) {
      await db.exec(shim.default);
      await db.exec(init.default);
      await db.exec(fix.default);
      await db.exec(fix4.default);
      await db.exec(seed.default);
      await db.exec(demo.default);
    } else {
      const v = await db.query(`select to_regprocedure('public.release_hold(uuid,text)') is not null as ok`);
      if (!(v.rows[0] as any).ok) await db.exec(fix4.default);
    }
    // later fixes are plain create-or-replace: safe to re-run on every open
    await db.exec(fix7.default);
    await db.exec(fix8.default);
    await db.exec(fix9.default);
    await db.exec(fix10.default);
    await db.exec(fix12.default);
    await db.exec(fix13.default);
    await db.exec(fix14.default);
    await db.exec(fix15.default);
    await db.exec(demoDp.default);
    await db.exec(clubSet.default);
    await db.exec(demoMoney.default);
    await db.exec(demoGrowth.default);
    await db.exec(demoBasics.default);
    return db;
  }
  const db = () => (dbp ??= open());

  function run<T>(f: (db: PGlite) => Promise<T>): Promise<T> {
    const p = queue.then(async () => f(await db()));
    queue = p.catch(() => undefined);
    return p;
  }

  async function asUser<T>(d: PGlite, sql: string, params: unknown[]): Promise<T> {
    await d.exec('reset role');
    await d.query(`select set_config('request.jwt.claims', $1, false), set_config('request.headers', $2, false)`, [
      sess ? JSON.stringify({ sub: sess.sub, email: sess.email, role: 'authenticated' }) : '',
      JSON.stringify({ 'x-forwarded-for': '127.0.0.1' }),
    ]);
    await d.exec(`set role ${sess ? 'authenticated' : 'anon'}`);
    try { return (await d.query<{ r: T }>(sql, params)).rows[0].r; }
    finally { await d.exec('reset role'); }
  }

  return {
    mode: 'demo',
    session: () => sess,
    rpc(fn, args = {}) {
      const names = Object.keys(args);
      const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
      return run((d) => asUser<any>(d, sql, names.map((n) => args[n]))).catch((e) => { throw normalize(e); });
    },
    async sendCode(email, create = true) {
      if (!create) {
        const ok = await run(async (d) => { await d.exec('reset role'); return (await d.query(`select 1 from auth.users where email = $1`, [email.toLowerCase().trim()])).rows.length > 0; });
        if (!ok) throw new ApiError('no_account');
      }
      const code = String(Math.floor(100000 + Math.random() * 900000));
      codes.set(email.toLowerCase(), code);
      await new Promise((r) => setTimeout(r, 400));
      return { demoCode: code };
    },
    async verifyCode(email, code) {
      const em = email.toLowerCase().trim();
      if (codes.get(em) !== code.trim()) throw new ApiError('bad_code');
      codes.delete(em);
      const sub = await run(async (d) => {
        await d.exec('reset role');
        const r = await d.query<{ id: string }>(
          `insert into auth.users (email) values ($1) on conflict (email) do update set email = excluded.email returning id`, [em]);
        return r.rows[0].id;
      });
      sess = { email: em, sub };
      localStorage.setItem('demo_session', JSON.stringify(sess));
      emitAuth();
    },
    async signInPassword(email, password) {
      const em = email.toLowerCase().trim();
      const pw: Record<string, string> = JSON.parse(localStorage.getItem('demo_pw') || '{}');
      if (!pw[em] || pw[em] !== await sha(password)) throw new ApiError('bad_password');
      const sub = await run(async (d) => { await d.exec('reset role'); return (await d.query<{ id: string }>(`select id from auth.users where email = $1`, [em])).rows[0]?.id; });
      if (!sub) throw new ApiError('bad_password');
      sess = { email: em, sub }; localStorage.setItem('demo_session', JSON.stringify(sess)); emitAuth();
    },
    async setPassword(password) {
      if (!sess) throw new ApiError('sign_in_required');
      if (password.length < 8) throw new ApiError('weak_password');
      const pw: Record<string, string> = JSON.parse(localStorage.getItem('demo_pw') || '{}');
      pw[sess.email] = await sha(password); localStorage.setItem('demo_pw', JSON.stringify(pw));
    },
    async providers() { return { google: false }; },
    async signInGoogle() { throw new ApiError('error'); },
    async signOut() { sess = null; localStorage.removeItem('demo_session'); emitAuth(); },
    async reset() {
      sess = null; localStorage.removeItem('demo_session');
      const old = dbp; dbp = null;
      if (old) await (await old).close().catch(() => undefined);
      dbp = open(true);
      await dbp;
      emitAuth();
    },
  };
}

// ───────────── live backend (Supabase) ─────────────

function liveBackend(url: string, key: string): Backend {
  let sess: Session = null;
  const clientP = import('@supabase/supabase-js').then(({ createClient }) => {
    // implicit flow: the emailed link works on any device/browser, not only the one that asked
    const c = createClient(url, key, { auth: { flowType: 'implicit', detectSessionInUrl: true, persistSession: true } });
    c.auth.getSession().then(({ data }) => {
      sess = data.session ? { email: data.session.user.email ?? '', sub: data.session.user.id } : null;
      emitAuth();
    });
    c.auth.onAuthStateChange((_e, s) => { sess = s ? { email: s.user.email ?? '', sub: s.user.id } : null; emitAuth(); });
    return c;
  });
  return {
    mode: 'live',
    session: () => sess,
    async rpc(fn, args = {}) {
      const c = await clientP;
      const { data, error } = await c.rpc(fn, args);
      if (error) throw normalize(error);
      return data;
    },
    async sendCode(email, create = true) {
      const c = await clientP;
      const { error } = await c.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: create, emailRedirectTo: location.origin + import.meta.env.BASE_URL },
      });
      if (error) {
        const m = (error.message || '').toLowerCase();
        throw new ApiError(error.status === 429 || m.includes('rate') ? 'slow_down'
          : !create && (m.includes('signups not allowed') || m.includes('not found')) ? 'no_account'
          : m.includes('not authorized') || m.includes('not allowed') ? 'email_not_allowed' : 'send_failed', error.message);
      }
      return {};
    },
    async signInPassword(email, password) {
      const c = await clientP;
      const { error } = await c.auth.signInWithPassword({ email: email.trim(), password });
      if (error) throw new ApiError(error.status === 429 ? 'slow_down' : 'bad_password');
    },
    async setPassword(password) {
      if (password.length < 8) throw new ApiError('weak_password');
      const c = await clientP;
      const { error } = await c.auth.updateUser({ password });
      if (error) throw new ApiError(/weak|short|characters/i.test(error.message) ? 'weak_password' : 'error', error.message);
    },
    async providers() {
      try {
        const r = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } });
        const j = await r.json();
        return { google: !!j?.external?.google };
      } catch { return { google: false }; }
    },
    async signInGoogle() {
      const c = await clientP;
      const { error } = await c.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + import.meta.env.BASE_URL } });
      if (error) throw new ApiError('error', error.message);
    },
    async verifyCode(email, code) {
      const c = await clientP;
      const { error } = await c.auth.verifyOtp({ email, token: code.trim(), type: 'email' });
      if (error) throw new ApiError(error.status === 429 ? 'slow_down' : 'bad_code');
    },
    async signOut() { const c = await clientP; await c.auth.signOut(); },
  };
}

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY_ = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
export const api: Backend = URL_ && KEY_ ? liveBackend(URL_, KEY_) : demoBackend();
