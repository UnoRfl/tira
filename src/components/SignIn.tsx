import { useRef, useState } from 'react';
import { api } from '../api';
import { ConsentCheck, ProfileFields, PromoCheck, ensureProfile, phoneOk, useApp } from '../ctx';
import { t } from '../i18n';
import { errText, type Me } from '../lib';
import { Spinner } from './Sheet';

/** Email → 6-digit code → profile (with privacy consent). Typed codes, no magic links (PLAN §6). */
export function SignIn({ onDone }: { onDone: (me: Me) => void }) {
  const { club, refreshMe } = useApp();
  const [step, setStep] = useState<'details' | 'code'>('details');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [promo, setPromo] = useState(false);
  const [code, setCode] = useState('');
  const [demoCode, setDemoCode] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);

  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim());
  const ready = emailOk && consent && !!name.trim() && phoneOk(phone);

  async function send() {
    setBusy(true); setErr('');
    try {
      try { localStorage.setItem('pending_profile', JSON.stringify({ email: email.trim().toLowerCase(), name, phone, consent, promo })); } catch { /* private mode */ }
      const r = await api.sendCode(email.trim());
      setDemoCode(r.demoCode);
      setStep('code');
      setTimeout(() => codeRef.current?.focus(), 50);
    } catch (e) { setErr(errText(e)); }
    finally { setBusy(false); }
  }

  async function verify(c = code) {
    setBusy(true); setErr('');
    try {
      await api.verifyCode(email.trim(), c);
      let me = await api.rpc<Me>('me');
      if (!me.profile || me.contact?.needs_consent || me.contact?.needs_details) me = await ensureProfile(club.id, name, consent, phone);
      if (promo && !me.contact?.promo_opt_in) me = await api.rpc<Me>('set_promo', { p_opt_in: true }).catch(() => me);
      await refreshMe();
      onDone(me);
    } catch (e) { setErr(errText(e)); setCode(''); setBusy(false); }
  }

  if (step === 'code') {
    return (
      <form className="stack" style={{ gap: 18 }} onSubmit={(e) => { e.preventDefault(); verify(); }}>
        <p className="muted">{t('We emailed a code to')} <b style={{ color: 'var(--ink)' }}>{email}</b>. {t('Type the 6-digit code from it.')}</p>
        <p className="tiny faint" style={{ marginTop: -8 }}>{t('Not there? Check Spam or Promotions.')}</p>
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
        {err && <div className="note err">{err}</div>}
        <button className="btn primary lg block" disabled={busy || code.length !== 6}>{busy ? <Spinner /> : t('Verify')}</button>
        <div className="row" style={{ justifyContent: 'center', gap: 22 }}>
          <button type="button" className="link small" onClick={() => { setStep('details'); setCode(''); }}>{t('Change email')}</button>
          <button type="button" className="link small" disabled={busy} onClick={send}>{t('Resend code')}</button>
        </div>
      </form>
    );
  }

  return (
    <form className="stack" style={{ gap: 16 }} onSubmit={(e) => { e.preventDefault(); if (ready) send(); }}>
      <ProfileFields name={name} setName={setName} phone={phone} setPhone={setPhone} />
      <label className="field"><span>{t('Email')}</span>
        <input className="input" type="email" autoComplete="email" inputMode="email" value={email}
          onChange={(e) => setEmail(e.target.value)} placeholder="you@email.com" />
      </label>
      <ConsentCheck checked={consent} onChange={setConsent} />
      <PromoCheck checked={promo} onChange={setPromo} />
      {err && <div className="note err">{err}</div>}
      <button className="btn primary lg block" disabled={busy || !ready}>
        {busy ? <Spinner /> : t('Email me a code')}
      </button>
    </form>
  );
}
