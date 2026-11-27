import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n';

/** AI-generated artwork lives in /public/brand (prompts in BRAND-PROMPTS.md).
 *  Missing file → dashed placeholder naming the file in dev, nothing in production. */
export function BrandImg({ name, alt = '', className }: { name: string; alt?: string; className?: string }) {
  const [ok, setOk] = useState(true);
  if (!ok) return <div className={`ph ${import.meta.env.DEV ? '' : 'quiet'} ${className ?? ''}`} aria-hidden>{name}</div>;
  return <img src={`${import.meta.env.BASE_URL}brand/${name}`} alt={alt} className={className} decoding="async" onError={() => setOk(false)} />;
}

/** The TIRA wordmark: condensed heavy caps, a lime ball in flight, tracked tag underneath. */
export function Wordmark({ name, small }: { name: string; small?: boolean }) {
  return (
    <span className={`wordmark ${small ? 'sm' : ''}`} aria-label={name}>
      <span className="wm-word" aria-hidden>{name.toUpperCase()}<i className="wm-ball" /></span>
      <span className="wm-tag" aria-hidden>{'PICKLEBALL'.split('').map((c, i) => <span key={i}>{c}</span>)}</span>
    </span>
  );
}

// Back closes the open sheet (as on any phone app) instead of leaving the page.
let openSheets = 0;
const onSheetEntry = () => !!(history.state && history.state.sheet);

export function Sheet({ onClose, title, children }: { onClose: () => void; title: ReactNode; children: ReactNode }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    openSheets++;
    if (!onSheetEntry()) history.pushState({ ...(history.state ?? {}), sheet: true }, '');
    const pop = () => { if (!onSheetEntry()) closeRef.current(); };
    window.addEventListener('popstate', pop);
    return () => {
      window.removeEventListener('popstate', pop);
      openSheets--;
      // closed from the UI: drop the history entry we added (deferred so a remount can claim it)
      setTimeout(() => { if (openSheets === 0 && onSheetEntry()) history.back(); }, 0);
    };
  }, []);
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', f);
    const o = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', f); document.body.style.overflow = o; };
  }, [onClose]);
  // portal: a sheet opened inside a positioned page (desk) must still cover the screen and scroll
  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet dark gridbg" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="grab" />
        <div className="sheet-head">
          {typeof title === 'string' ? <h2>{title}</h2> : title}
          <button className="btn icon" onClick={onClose} aria-label={t('Close')}>✕</button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export type AskOpts = {
  title: string; body?: ReactNode; ok: string; cancel?: string;
  /** quick-pick reasons; the field stays optional and free to type */
  reasons?: string[]; danger?: boolean;
  /** a highlighted line (money lost, etc.) */ warn?: ReactNode;
  /** they must tick this before the OK button works */ mustTick?: string;
};

/** Confirm step for anything that cancels, removes or frees a court. Resolves the reason ('' = none) or null. */
export function ConfirmSheet({ opts, onDone }: { opts: AskOpts; onDone: (reason: string | null) => void }) {
  const [reason, setReason] = useState('');
  const [ticked, setTicked] = useState(false);
  return (
    <Sheet onClose={() => onDone(null)} title={opts.title}>
      <form className="stack" style={{ gap: 16 }} onSubmit={(e) => { e.preventDefault(); onDone(reason.trim()); }}>
        {opts.body && <div className="muted">{opts.body}</div>}
        {opts.warn && <div className="note warn"><span>{opts.warn}</span></div>}
        {opts.reasons && (
          <div className="stack" style={{ gap: 10 }}>
            <label className="field"><span>{t('Reason (optional)')}</span>
              <input className="input" list="ask-reasons" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('Pick or type one')} />
              <datalist id="ask-reasons">{opts.reasons.map((r) => <option key={r} value={r} />)}</datalist>
            </label>
            <div className="chips" role="group" aria-label={t('Common reasons')}>
              {opts.reasons.map((r) => (
                <button type="button" key={r} className="chip" aria-pressed={reason === r} onClick={() => setReason(reason === r ? '' : r)}>{r}</button>
              ))}
            </div>
          </div>
        )}
        {opts.mustTick && <label className="check"><input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} /><span>{opts.mustTick}</span></label>}
        <div className="row confirm-row">
          <button type="button" className="btn grow" onClick={() => onDone(null)}>{opts.cancel ?? t('Keep it')}</button>
          <button className={`btn grow ${opts.danger === false ? 'primary' : 'ink-btn'}`} autoFocus={!opts.reasons && !opts.mustTick} disabled={!!opts.mustTick && !ticked}>{opts.ok}</button>
        </div>
      </form>
    </Sheet>
  );
}

export const Spinner = () => <span className="spinner" aria-hidden />;

export function Loading({ label = t('Loading') }: { label?: string }) {
  return <div className="center muted"><Spinner /><span className="small">{label}…</span></div>;
}

export function ErrorBox({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="note err">
      <span>{text}</span>
      {onRetry && <button className="btn sm" onClick={onRetry}>{t('Retry')}</button>}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="center">
      <BrandImg name="empty.png" className="empty-art" />
      <h3>{title}</h3>
      {children && <div className="muted small">{children}</div>}
    </div>
  );
}
