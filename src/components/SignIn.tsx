import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { ensureProfile, useApp } from '../ctx';
import { t } from '../i18n';
import { errText, type Me } from '../lib';
import { Spinner } from './Sheet';

const RECENT = 'recent_emails';
const readRecent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT) || '[]').slice(0, 3); } catch { return []; } };
const saveRecent = (em: string) => { try { localStorage.setItem(RECENT, JSON.stringify([em, ...readRecent().filter((x) => x !== em)].slice(0, 3))); } catch { /* private mode */ } };
const dropRecent = (em: string) => { try { localStorage.setItem(RECENT, JSON.stringify(readRecent().filter((x) => x !== em))); } catch { /* ignore */ } };

/** Players: email → 6-digit code (or one tap on a recent email / Google). Name + mobile are asked when booking.
 *  Staff: email + password, or a code for an existing account only. Typed codes, never magic links. */
export function SignIn({ onDone, staff = false }: { onDone: (me: Me) => void; staff?: boolean }) {
  const { club, refreshMe } = useApp();
  const [step, setStep] = useState<'start' | 'code'>('start');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [usePw, setUsePw] = useState(staff);
  const [recent, setRecent] = useState(readRecent);
  const [google, setGoogle] = useState(false);
  const [code, setCode] = useState('');
  const [demoCode, setDemoCode] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!staff) api.providers().then((p) => setGoogle(p.google), () => undefined); }, [staff]);

  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim());

  /** Signed in: players get a profile (agreeing by continuing); staff must really be staff. */
  async function finish() {
    let me = await api.rpc<Me>('me');
    if (staff) {
      if (me.role !== 'staff' && me.role !== 'owner') { await api.signOut(); throw new ApiError('not_staff_account'); }
    } else if (!me.profile || me.contact?.needs_consent) {
      me = await ensureProfile(club.id, '', true, null);
    }
    if (!staff) saveRecent(email.trim().toLowerCase());
    await refreshMe();
    onDone(me);
  }

  async function send(em = email.trim()) {
    setBusy(true); setErr(''); setEmail(em);
    try {
      try { localStorage.setItem('pending_profile', JSON.stringify({ email: em.toLowerCase(), name: '', consent: true })); } catch { /* private mode */ }
      const r = await api.sendCode(em, !staff);
      setDemoCode(r.demoCode);
      setStep('code');
      setTimeout(() => codeRef.current?.focus(), 50);
    } catch (e) { setErr(errText(e)); }
    finally { setBusy(false); }
  }

  async function verify(c = code) {
    setBusy(true); setErr('');
    try { await api.verifyCode(email.trim(), c); await finish(); }
    catch (e) { setErr(errText(e)); setCode(''); setBusy(false); }
  }

  async function withPassword() {
    setBusy(true); setErr('');
    try { await api.signInPassword(email, password); await finish(); }
    catch (e) { setErr(errText(e)); setBusy(false); }
  }

  if (step === 'code') {
    return (
      <form className="stack" style={{ gap: 18 }} onSubmit={(e) => { e.preventDefault(); verify(); }}>
        <p className="muted">{t('Code sent to')} <b style={{ color: 'var(--ink)' }}>{email}</b></p>
        {demoCode && (
          <div className="note info">
            <span>{t('Demo code')} <b className="num" style={{ letterSpacing: '.2em', fontSize: '1.1rem' }}>{demoCode}</b></span>
            <button type="button" className="btn sm" onClick={() => { setCode(demoCode); verify(demoCode); }}>{t('Use it')}</button>
          </div>
        )}
        <label style={{ position: 'relative', display: 'block' }}>
          <span className="sr" style={{ position: 'absolute', opacity: 0 }}>{t('6-digit code')}</span>
          <div className="otp" aria-hidden>
            {Array.from({ length: 6 }, (_, i) => (
              <input key={i} className="input" tabIndex={-1} readOnly value={code[i] ?? ''}
                style={i === Math.min(code.length, 5) && !busy ? { boxShadow: 'var(--press), 0 0 0 2.5px var(--ink)' } : undefined} />
            ))}
          </div>
          <input ref={codeRef} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code}
            aria-label={t('6-digit code')}
            style={{ position: 'absolute', inset: 0, opacity: 0, width: '100%', fontSize: 16 }}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, '').slice(0, 6);
              setCode(v);
              if (v.length === 6) verify(v);
            }} />
        </label>
        <p className="tiny faint" style={{ margin: '-6px 0 0' }}>{t('Not there? Check Spam or Promotions.')}</p>
        {err && <div className="note err">{err}</div>}
        <button className="btn primary lg block" disabled={busy || code.length !== 6}>{busy ? <Spinner /> : t('Verify')}</button>
        <div className="row" style={{ justifyContent: 'center', gap: 22 }}>
          <button type="button" className="link small" onClick={() => { setStep('start'); setCode(''); setErr(''); }}>{t('Change email')}</button>
          <button type="button" className="link small" disabled={busy} onClick={() => send()}>{t('Resend code')}</button>
        </div>
      </form>
    );
  }

  if (staff) {
    return (
      <form className="stack" style={{ gap: 16 }} onSubmit={(e) => { e.preventDefault(); if (!emailOk) return; if (usePw) withPassword(); else send(); }}>
        <label className="field"><span>{t('Staff email')}</span>
          <input className="input" type="email" autoComplete="username" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </label>
        {usePw && (
          <label className="field"><span>{t('Password')}</span>
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        {err && <div className="note err">{err}</div>}
        <button className="btn primary lg block" disabled={busy || !emailOk || (usePw && !password)}>
          {busy ? <Spinner /> : usePw ? t('Sign in') : t('Email me a code')}
        </button>
        <button type="button" className="link small" style={{ alignSelf: 'center' }} onClick={() => { setUsePw(!usePw); setErr(''); }}>
          {usePw ? t('No password yet? Use an email code') : t('Use my password')}
        </button>
      </form>
    );
  }

  return (
    <form className="stack" style={{ gap: 14 }} onSubmit={(e) => { e.preventDefault(); if (emailOk) send(); }}>
      {recent.length > 0 && (
        <div className="quick" role="group" aria-label={t('Recent')}>
          {recent.map((em) => (
            <div key={em} className="quick-row">
              <button type="button" className="quick-go" disabled={busy} onClick={() => send(em)}>
                <span className="avatar">{em[0].toUpperCase()}</span><span className="quick-mail">{em}</span><b>{t('Continue')}</b>
              </button>
              <button type="button" className="quick-x" aria-label={t('Forget {email}', { email: em })} onClick={() => { dropRecent(em); setRecent(readRecent()); }}>✕</button>
            </div>
          ))}
        </div>
      )}
      {google && (
        <button type="button" className="btn lg block google" disabled={busy}
          onClick={async () => { setBusy(true); try { await api.signInGoogle(); } catch (e) { setErr(errText(e)); setBusy(false); } }}>
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
          {t('Continue with Google')}
        </button>
      )}
      {(recent.length > 0 || google) && <div className="or"><span>{t('or')}</span></div>}
      <label className="field"><span>{t('Email')}</span>
        <input className="input" type="email" autoComplete="email" inputMode="email" value={email}
          onChange={(e) => setEmail(e.target.value)} placeholder="you@email.com" />
      </label>
      {err && <div className="note err">{err}</div>}
      <button className="btn primary lg block" disabled={busy || !emailOk}>{busy ? <Spinner /> : t('Email me a code')}</button>
      <p className="tiny faint" style={{ margin: 0, textAlign: 'center' }}>{t('By continuing you agree to the')} <a href="#/privacy" target="_blank" rel="noreferrer">{t('privacy notice')}</a></p>
    </form>
  );
}

/** Signed-in staff: set or change the desk password so next time is email + password. */
export function SetPassword({ onDone }: { onDone: () => void }) {
  const { toast } = useApp();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <form className="stack" style={{ gap: 16 }} onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr('');
      try { await api.setPassword(pw); toast(t('Password saved')); onDone(); } catch (x) { setErr(errText(x)); setBusy(false); }
    }}>
      <input type="email" autoComplete="username" hidden readOnly value={api.session()?.email ?? ''} />
      <label className="field"><span>{t('New password')}</span>
        <input className="input" type="password" autoComplete="new-password" minLength={8} value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
      </label>
      {err && <div className="note err">{err}</div>}
      <button className="btn primary lg block" disabled={busy || pw.length < 8}>{busy ? <Spinner /> : t('Save password')}</button>
    </form>
  );
}
