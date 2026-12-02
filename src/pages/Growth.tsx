import { api } from '../api';
import { Empty, ErrorBox, Loading } from '../components/Sheet';
import { useApp } from '../ctx';
import { LOCALE, t } from '../i18n';
import { downloadCSV, errText, fmtDay, useLoad } from '../lib';

type Month = { m: string; open_hours: number; played_hours: number; games: number; online: number; players: number; new_players: number;
  bookings: number; no_shows: number; cancels: number; signups: number };
type Growth = {
  months: Month[];
  cohorts: { m: string; size: number; r: (number | null)[] }[];
  range: { started: number; confirmed: number; played: number; cancelled: number; no_show: number; expired: number;
    lead: { same_day: number; d1_2: number; d3_6: number; d7: number } };
  players: { active: number; repeat: number; avg_games: number; new: number; back30_base: number; back30: number; lifetime: number; lifetime_games: number };
};

const pc = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const mLabel = (m: string, long = false) => new Intl.DateTimeFormat(LOCALE, { month: long ? 'long' : 'short', year: long ? 'numeric' : undefined, timeZone: 'UTC' }).format(new Date(m + '-15T00:00:00Z'));

function Panel({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return <section className="card money-panel"><div className="spread"><h3>{title}</h3>{aside}</div>{children}</section>;
}

/** 12 monthly columns of one number; `pct` shows it as a percent. */
function MonthCols({ rows, pct }: { rows: { m: string; v: number; note?: string }[]; pct?: boolean }) {
  const max = pct ? 100 : Math.max(1, ...rows.map((r) => r.v));
  if (!rows.some((r) => r.v)) return <Empty title={t('Nothing yet')} />;
  return (
    <div className="cols">
      {rows.map((r, i) => (
        <div key={r.m} className="col" title={`${mLabel(r.m, true)} · ${r.v}${pct ? '%' : ''}${r.note ? ' · ' + r.note : ''}`}>
          <span className="col-track"><i style={{ height: `${Math.min(100, (r.v / max) * 100)}%` }} /></span>
          <small>{(rows.length - 1 - i) % 3 === 0 ? mLabel(r.m) : ''}</small>
        </div>
      ))}
    </div>
  );
}

/** Horizontal count bars, in the given order. */
function Counts({ rows }: { rows: { label: string; n: number; of?: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  if (!rows.some((r) => r.n)) return <Empty title={t('Nothing yet')} />;
  return (
    <div className="hbars">
      {rows.map((r) => (
        <div key={r.label} className="hbar">
          <span className="hbar-l">{r.label}</span>
          <span className="hbar-track"><i style={{ width: `${(r.n / max) * 100}%` }} /></span>
          <span className="hbar-v num">{r.n}{r.of ? <span className="faint"> · {pc(r.n, r.of)}%</span> : null}</span>
        </div>
      ))}
    </div>
  );
}

export function GrowthView({ from, to }: { from: string; to: string }) {
  const { club } = useApp();
  const r = useLoad(() => api.rpc<Growth>('growth_overview', { p_club: club.id, p_from: from, p_to: to }), [from, to]);
  if (r.error) return <ErrorBox text={errText(r.error)} onRetry={() => r.reload()} />;
  if (!r.data) return <Loading />;
  const g = r.data, p = g.players, f = g.range;
  const last = g.months[g.months.length - 1], prev = g.months[g.months.length - 2];
  const occ = (m?: Month) => (m ? pc(m.played_hours, m.open_hours) : 0);
  const exportCsv = () => downloadCSV(`tira_growth_${g.months[0]?.m}_${last?.m}.csv`, g.months.map((m) => ({
    month: m.m, courts_used_pct: occ(m), played_hours: m.played_hours, open_hours: m.open_hours, games: m.games, online_pct: pc(m.online, m.games),
    players: m.players, new_players: m.new_players, returning_players: m.players - m.new_players, sign_ups: m.signups,
    no_show_pct: pc(m.no_shows, m.bookings), cancel_pct: pc(m.cancels, m.bookings) })));

  return (
    <div className="stack" style={{ gap: 26 }}>
      <div className="kpis money-kpis">
        <div className="kpi"><b>{p.active}</b><span>{t('players')}</span></div>
        <div className="kpi"><b>{p.new}</b><span>{t('new players')}</span></div>
        <div className="kpi"><b>{pc(p.repeat, p.active)}%</b><span>{t('played 2+ times')}</span></div>
        <div className="kpi"><b>{p.back30_base ? pc(p.back30, p.back30_base) + '%' : '—'}</b><span>{t('back within 30 days')}</span></div>
      </div>
      <div className="kpis money-kpis">
        <div className="kpi"><b>{occ(last)}%</b><span>{t('courts used this month')}{prev ? <em className={`delta ${occ(last) >= occ(prev) ? 'up' : 'down'}`}>{occ(prev)}%</em> : null}</span></div>
        <div className="kpi"><b>{pc(f.no_show, f.confirmed)}%</b><span>{t('no-shows')}</span></div>
        <div className="kpi"><b>{p.lifetime}</b><span>{t('players all time')}</span></div>
        <div className="kpi"><b>{p.lifetime_games}</b><span>{t('games all time')}</span></div>
      </div>

      <Panel title={t('Courts used by month')} aside={<button className="btn sm" onClick={exportCsv}>{t('Export CSV')}</button>}>
        <MonthCols pct rows={g.months.map((m) => ({ m: m.m, v: occ(m), note: t('{n} h played', { n: m.played_hours }) }))} />
      </Panel>

      <div className="money-grid two">
        <Panel title={t('Players by month')}>
          <MonthCols rows={g.months.map((m) => ({ m: m.m, v: m.players, note: t('{a} new, {b} returning', { a: m.new_players, b: m.players - m.new_players }) }))} />
        </Panel>
        <Panel title={t('Booked online by month')}>
          <MonthCols pct rows={g.months.map((m) => ({ m: m.m, v: pc(m.online, m.games) }))} />
        </Panel>
      </div>

      <Panel title={t('Who comes back')}>
        {g.cohorts.length ? (
          <div style={{ overflowX: 'auto' }}>
            <table className="t money-t cohort">
              <thead><tr><th>{t('First game')}</th><th>{t('Players')}</th><th>{t('+1 month')}</th><th>{t('+2 months')}</th><th>{t('+3 months')}</th></tr></thead>
              <tbody>{g.cohorts.slice().reverse().map((c) => (
                <tr key={c.m}><td>{mLabel(c.m, true)}</td><td className="num">{c.size}</td>
                  {c.r.map((n, i) => <td key={i} className="num" style={n === null ? undefined : { ['--a' as any]: pc(n, c.size) / 100 }}>{n === null ? '' : `${pc(n, c.size)}%`}</td>)}
                </tr>))}</tbody>
            </table>
          </div>
        ) : <Empty title={t('Nothing yet')} />}
      </Panel>

      <div className="money-grid two">
        <Panel title={t('Online bookings')}>
          <Counts rows={[
            { label: t('Started'), n: f.started },
            { label: t('Confirmed'), n: f.confirmed, of: f.started },
            { label: t('Played'), n: f.played, of: f.started },
            { label: t('Cancelled'), n: f.cancelled, of: f.started },
            { label: t('No-show'), n: f.no_show, of: f.started },
            { label: t('Left unfinished'), n: f.expired, of: f.started },
          ]} />
        </Panel>
        <Panel title={t('Booked how far ahead')}>
          <Counts rows={[
            { label: t('Same day'), n: f.lead.same_day, of: f.confirmed },
            { label: t('1–2 days'), n: f.lead.d1_2, of: f.confirmed },
            { label: t('3–6 days'), n: f.lead.d3_6, of: f.confirmed },
            { label: t('7+ days'), n: f.lead.d7, of: f.confirmed },
          ]} />
        </Panel>
      </div>

      <Panel title={t('No-shows and cancels by month')}>
        <table className="t money-t">
          <thead><tr><th>{t('Month')}</th><th>{t('Bookings')}</th><th>{t('No-show')}</th><th>{t('Cancelled')}</th><th>{t('Sign-ups')}</th></tr></thead>
          <tbody>{g.months.slice().reverse().filter((m) => m.bookings || m.signups).map((m) => (
            <tr key={m.m}><td>{mLabel(m.m, true)}</td><td className="num">{m.bookings}</td><td className="num">{pc(m.no_shows, m.bookings)}%</td>
              <td className="num">{pc(m.cancels, m.bookings)}%</td><td className="num">{m.signups}</td></tr>))}</tbody>
        </table>
      </Panel>
      <Ratings from={from} to={to} />
    </div>
  );
}

type Fb = { count: number; avg: number; by_star: Record<string, number>; recent: { stars: number; comment: string; at: string; who: string | null; ref_code: string }[] };

/** After-game star ratings from the follow-up email. */
function Ratings({ from, to }: { from: string; to: string }) {
  const { club } = useApp();
  const r = useLoad(() => api.rpc<Fb>('feedback_summary', { p_club: club.id, p_from: from, p_to: to }), [from, to]);
  if (!r.data) return null;
  const f = r.data;
  return (
    <Panel title={t('Player ratings')} aside={f.count ? <b className="num">{Number(f.avg).toFixed(1)} ★ · {t('{n} ratings', { n: f.count })}</b> : undefined}>
      {!f.count ? <Empty title={t('No ratings yet')} /> : (
        <div className="stack" style={{ gap: 16 }}>
          <div className="star-bars">{[5, 4, 3, 2, 1].map((s) => { const n = f.by_star[s] ?? 0; return (
            <div key={s} className="star-bar"><span>{s} ★</span><span className="track"><i style={{ width: `${pc(n, f.count)}%` }} /></span><b className="num">{n}</b></div>); })}</div>
          {f.recent.filter((x) => x.comment).length > 0 && (
            <div className="list">{f.recent.filter((x) => x.comment).map((x, i) => (
              <div key={i} className="quote"><b>{'★'.repeat(x.stars)}</b> <span>{x.comment}</span>
                <div className="small faint">{[x.who, x.ref_code, fmtDay(x.at)].filter(Boolean).join(' · ')}</div></div>))}</div>
          )}
        </div>
      )}
    </Panel>
  );
}
