import { useEffect, useState } from 'react';
import { api } from '../api';
import { ErrorBox, Loading, Spinner } from '../components/Sheet';
import { useApp } from '../ctx';
import { t } from '../i18n';
import { errText, fmtDayLong, fmtTime, useHash, useLoad } from '../lib';

type Info = { ref_code: string; court_name: string; start: string; end: string; done: boolean; stars: number | null } | null;

/** #/rate/<token>?s=4: the link in the after-game email. The star tapped there is saved right away. */
export function Rate() {
  const { club } = useApp();
  const [route] = useHash();
  const m = route.match(/^\/rate\/([a-f0-9]+)(?:\?s=(\d))?/);
  const token = m?.[1] ?? '';
  const first = Number(m?.[2] ?? 0);
  const info = useLoad(() => api.rpc<Info>('feedback_info', { p_token: token }), [token]);
  const [stars, setStars] = useState(first);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');

  async function save(s: number, c: string) {
    setBusy(true); setErr('');
    try { await api.rpc('submit_feedback', { p_token: token, p_stars: s, p_comment: c }); setSaved(true); }
    catch (e) { setErr(errText(e)); }
    finally { setBusy(false); }
  }
  // the star from the email counts even if they never press Send
  useEffect(() => { if (first >= 1 && first <= 5 && token) save(first, '').then(() => setSaved(false)); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  if (info.error) return <section className="wrap section"><ErrorBox text={errText(info.error)} /></section>;
  if (info.loading && !info.data) return <section className="wrap section"><Loading /></section>;
  if (!info.data) return <section className="wrap section"><div className="card stack"><h2>{t('Link not found')}</h2><a className="btn" href="#/">{t('Book a court')}</a></div></section>;
  const b = info.data;

  return (
    <section className="wrap section">
      <div className="card br stack rate" style={{ gap: 20, maxWidth: 520, margin: '0 auto' }}>
        <h2 className="tx-speed" style={{ fontSize: 'clamp(2.4rem, 7vw, 3.4rem)' }}>{saved ? t('Thank you') : t('How was your game?')}</h2>
        <p className="muted">{b.court_name} · {fmtDayLong(b.start, club.timezone)} · {fmtTime(b.start, club.timezone)}</p>
        {saved ? (
          <a className="btn primary lg block" href="#/">{t('Book your next game')}</a>
        ) : (
          <>
            <div className="stars" role="radiogroup" aria-label={t('Rating')}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" role="radio" aria-checked={stars === n} aria-label={t('{n} of 5', { n })}
                  className={n <= stars ? 'on' : ''} onClick={() => setStars(n)}>★</button>
              ))}
            </div>
            <label className="field"><span>{t('Anything we should know? (optional)')}</span>
              <textarea className="input" rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
            </label>
            {err && <div className="note err">{err}</div>}
            <button className="btn primary lg block" disabled={busy || !stars} onClick={() => save(stars, comment)}>{busy ? <Spinner /> : t('Send')}</button>
          </>
        )}
      </div>
    </section>
  );
}
