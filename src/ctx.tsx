import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfirmSheet, type AskOpts } from './components/Sheet';
import { api } from './api';
import { errText, useSession, type Club, type Me } from './lib';
import { t } from './i18n';

type Ctx = {
  club: Club;
  me: Me | null;
  refreshMe: () => Promise<Me | null>;
  toast: (msg: string, kind?: 'ok' | 'err' | 'info') => void;
  /** styled confirm: resolves the typed/picked reason ('' when none) or null when backed out */
  ask: (o: AskOpts) => Promise<string | null>;
};
const C = createContext<Ctx | null>(null);
export const useApp = () => useContext(C)!;

type Pending = { email: string; name: string; phone?: string; consent: boolean; promo?: boolean };
const readPending = (): Pending | null => { try { return JSON.parse(localStorage.getItem('pending_profile') || 'null'); } catch { return null; } };
const clearPending = () => { try { localStorage.removeItem('pending_profile'); } catch { /* ignore */ } };

// One in-flight ensure_profile at a time (the code form and the link landing can both trigger it).
let inflight: Promise<Me> | null = null;
export function ensureProfile(club: string, name: string, consent: boolean, phone: string | null = null): Promise<Me> {
  inflight ??= api.rpc<Me>('ensure_profile', { p_club: club, p_name: name, p_phone: phone, p_consent: consent })
    .finally(() => { inflight = null; });
  return inflight.then((m) => { clearPending(); return m; });
}

export function AppProvider({ club, children }: { club: Club; children: ReactNode }) {
  const session = useSession();
  const [me, setMe] = useState<Me | null>(null);
  const [tm, setT] = useState<{ msg: string; kind: string; id: number } | null>(null);

  const refreshMe = useCallback(async () => {
    const s = api.session();
    if (!s) { setMe(null); return null; }
    try {
      let m = await api.rpc<Me>('me');
      // Signed in by the emailed link: finish the profile with what they typed before.
      if (!m.profile || m.contact?.needs_consent || m.contact?.needs_details) {
        const p = readPending();
        if (p && p.consent && p.email === s.email.toLowerCase()) {
          m = await ensureProfile(club.id, p.name, true, p.phone ?? null).catch(() => m);
          if (p.promo && m.profile) m = await api.rpc<Me>('set_promo', { p_opt_in: true }).catch(() => m);
        }
      }
      setMe(m);
      return m;
    } catch { setMe(null); return null; }
  }, [club.id]);
  useEffect(() => { refreshMe(); }, [session, refreshMe]);

  const toast = useCallback((msg: string, kind: 'ok' | 'err' | 'info' = 'ok') => {
    const id = Date.now();
    setT({ msg, kind, id });
    setTimeout(() => setT((x) => (x?.id === id ? null : x)), 3200);
  }, []);

  const [asking, setAsking] = useState<AskOpts | null>(null);
  const resolver = useRef<((r: string | null) => void) | null>(null);
  const ask = useCallback((o: AskOpts) => new Promise<string | null>((res) => { resolver.current?.(null); resolver.current = res; setAsking(o); }), []);

  const needsFinish = !!session && !!me && (!me.profile || !!me.contact?.needs_consent || !!me.contact?.needs_details);

  return (
    <C.Provider value={{ club, me, refreshMe, toast, ask }}>
      {children}
      {needsFinish && <FinishProfile club={club.id} me={me} onDone={async () => { await refreshMe(); toast(t('You’re signed in')); }} />}
      {asking && <ConfirmSheet opts={asking} onDone={(r) => { setAsking(null); resolver.current?.(r); resolver.current = null; }} />}
      {tm && <div className={`toast ${tm.kind}`} role="status">{tm.msg}</div>}
    </C.Provider>
  );
}

/** Shown when someone is signed in without a profile, consent, name or mobile number on file. */
function FinishProfile({ club, me, onDone }: { club: string; me: Me | null; onDone: () => void }) {
  const c = me?.contact;
  const [name, setName] = useState(c?.name ?? '');
  const [phone, setPhone] = useState(c?.phone ?? '');
  const needConsent = !me?.profile || !!c?.needs_consent;
  const [consent, setConsent] = useState(!needConsent);
  const [promo, setPromo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <div className="scrim">
      <form className="sheet stack" style={{ gap: 16 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr('');
        try { await ensureProfile(club, name, consent, phone); if (promo) await api.rpc('set_promo', { p_opt_in: true }).catch(() => undefined); onDone(); } catch (x) { setErr(errText(x)); setBusy(false); }
      }}>
        <div className="sheet-head"><h2>{t('One last step')}</h2><button type="button" className="btn sm ghost" onClick={() => api.signOut()}>{t('Sign out')}</button></div>
        <ProfileFields name={name} setName={setName} phone={phone} setPhone={setPhone} />
        {needConsent && <ConsentCheck checked={consent} onChange={setConsent} />}
        {needConsent && <PromoCheck checked={promo} onChange={setPromo} />}
        {err && <div className="note err">{err}</div>}
        <button className="btn primary lg block" disabled={busy || !consent || !name.trim() || !phoneOk(phone)}>{t('Continue')}</button>
      </form>
    </div>
  );
}

/** PH mobile: 09XX XXX XXXX, +63 9XX…, or 9XX… (the server stores 09XXXXXXXXX). */
export const phoneOk = (p: string) => /^(09\d{9}|639\d{9}|9\d{9})$/.test(p.replace(/\D/g, ''));

export function ProfileFields({ name, setName, phone, setPhone }: { name: string; setName: (v: string) => void; phone: string; setPhone: (v: string) => void }) {
  return (
    <>
      <label className="field"><span>{t('Name')}</span>
        <input className="input" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Juan dela Cruz" />
      </label>
      <label className="field"><span>{t('Mobile number')}</span>
        <input className="input" type="tel" autoComplete="tel" inputMode="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0917 123 4567" />
      </label>
    </>
  );
}

/** Optional: promo emails. Never pre-ticked. */
export function PromoCheck({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{t('Email me promos and open-play news')}</span></label>
  );
}

export function ConsentCheck({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{t('I agree to the')} <a href="#/privacy" target="_blank" rel="noreferrer">{t('privacy notice')}</a></span></label>
  );
}
