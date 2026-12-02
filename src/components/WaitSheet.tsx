import { useState } from 'react';
import { api } from '../api';
import { useApp } from '../ctx';
import { t } from '../i18n';
import { errText, fmtDayLong, fmtTime } from '../lib';
import type { Pick } from './CourtGrid';
import { Sheet, Spinner } from './Sheet';
import { SignIn } from './SignIn';

/** Tapped a booked slot: offer to be told if it frees up. */
export function WaitSheet({ pick, courtName, onClose }: { pick: Pick; courtName: string; onClose: () => void }) {
  const { club, me } = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  const [anyCourt, setAnyCourt] = useState(true);
  const minutes = Math.min(...club.slot_minutes);
  const end = new Date(new Date(pick.start).getTime() + minutes * 60e3).toISOString();

  async function join() {
    setBusy(true); setErr('');
    try {
      await api.rpc('join_waitlist', { p_club: club.id, p_court: anyCourt ? null : pick.courtId, p_start: pick.start, p_minutes: minutes });
      setDone(true);
    } catch (e) { setErr(errText(e)); }
    finally { setBusy(false); }
  }

  return (
    <Sheet onClose={onClose} title={done ? t('You’re on the list') : t('This time is booked')}>
      <div className="stack" style={{ gap: 16 }}>
        <div className={`slot-card c${pick.courtIdx % 2}`}>
          <span className="k">{anyCourt && club.courts.length > 1 ? t('Any court') : courtName}</span>
          <span className="t">{fmtTime(pick.start, club.timezone)} – {fmtTime(end, club.timezone)}</span>
          <span className="d">{fmtDayLong(pick.start, club.timezone)}</span>
        </div>
        {done ? (
          <>
            <p className="muted">{t('We’ll email you if it opens up. First to book gets it.')}</p>
            <button className="btn primary lg block" onClick={onClose}>{t('OK')}</button>
          </>
        ) : !me?.profile ? (
          <>
            <p className="muted">{t('Sign in to get told if it opens up.')}</p>
            <SignIn onDone={() => undefined} />
          </>
        ) : (
          <>
            {club.courts.length > 1 && (
              <label className="check"><input type="checkbox" checked={anyCourt} onChange={(e) => setAnyCourt(e.target.checked)} /><span>{t('Any court is fine')}</span></label>
            )}
            {err && <div className="note err">{err}</div>}
            <button className="btn primary lg block" disabled={busy} onClick={join}>{busy ? <Spinner /> : t('Tell me if it opens up')}</button>
          </>
        )}
      </div>
    </Sheet>
  );
}
