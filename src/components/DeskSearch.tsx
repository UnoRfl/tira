import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useApp } from '../ctx';
import { t } from '../i18n';
import type { Tab } from '../pages/Desk';
import type { MoneyView } from '../pages/Money';

export type Cmd = { k: string; v?: string; tab?: Tab; money?: MoneyView; n?: number };
type Item = { label: string; group: string; words?: string; cmd: Cmd };

const TAB_ITEMS: Record<Tab, { label: string; words: string }> = {
  board: { label: 'Today', words: 'board bookings courts schedule check in ngayon' },
  dp: { label: 'Fees', words: 'reservation fee gcash refunds' },
  review: { label: 'Review', words: 'no-show no show strikes' },
  shop: { label: 'Sell', words: 'shop sell sales rental paddle balls drinks package membership shift cash benta' },
  members: { label: 'Members', words: 'people players customers contacts' },
  block: { label: 'Block courts', words: 'blackout tournament repairs close' },
  history: { label: 'History', words: 'log audit activity' },
  report: { label: 'Report', words: 'usage occupancy' },
  money: { label: 'Money', words: 'finance revenue profit income sales' },
};

/** "Go to…" box for the desk: sections, actions, booking codes and people, with inline autofill.
 *  Ctrl/⌘ K or / to focus, ↑ ↓ to pick, Tab or → to accept the grey completion, Enter to go. */
export function DeskSearch({ tabs, owner, onRun }: { tabs: Tab[]; owner: boolean; onRun: (c: Cmd) => void }) {
  const { club } = useApp();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [people, setPeople] = useState<{ name: string; email: string | null }[]>([]);
  const box = useRef<HTMLInputElement>(null);

  const base = useMemo<Item[]>(() => {
    const go = t('Go to');
    const act = t('Actions');
    const money = t('Money');
    const items: Item[] = tabs.map((k) => ({ label: t(TAB_ITEMS[k].label), group: go, words: TAB_ITEMS[k].words, cmd: { k: 'tab', tab: k } }));
    items.push(
      { label: t('Walk-in'), group: act, words: 'walk in phone booking new add', cmd: { k: 'walkin', tab: 'board' } },
      { label: t('Back to today'), group: act, words: 'date reset', cmd: { k: 'today', tab: 'board' } },
      { label: t('Import CSV'), group: act, words: 'members upload list', cmd: { k: 'csv', tab: 'members' } },
      { label: t('Promo email'), group: act, words: 'marketing send news', cmd: { k: 'promo', tab: 'members' } },
      { label: t('Export usage CSV'), group: act, words: 'report download excel', cmd: { k: 'export_usage', tab: 'report' } },
      { label: t('Desk password'), group: act, words: 'set change password login', cmd: { k: 'password' } },
      { label: t('Sign out'), group: act, words: 'logout log out', cmd: { k: 'signout' } },
      { label: t('Start or end shift'), group: act, words: 'shift cash count drawer open close', cmd: { k: 'tab', tab: 'shop' } },
    );
    if (owner) items.push(
      { label: t('Overview'), group: money, words: 'money profit summary dashboard', cmd: { k: 'tab', tab: 'money', money: 'overview' } },
      { label: t('Growth'), group: money, words: 'growth players retention occupancy investors traction cohorts no-shows', cmd: { k: 'tab', tab: 'money', money: 'growth' } },
      { label: t('Ledger'), group: money, words: 'money every peso transactions payments in out', cmd: { k: 'tab', tab: 'money', money: 'ledger' } },
      { label: t('Daily close'), group: money, words: 'money cash drawer count till end of day', cmd: { k: 'tab', tab: 'money', money: 'close' } },
      { label: t('Expenses'), group: money, words: 'money costs bills spending', cmd: { k: 'tab', tab: 'money', money: 'expenses' } },
      { label: t('Add expense'), group: money, words: 'money cost bill spend new', cmd: { k: 'add_expense', tab: 'money', money: 'expenses' } },
      { label: t('Equipment'), group: money, words: 'money gear nets paddles balls costing assets', cmd: { k: 'tab', tab: 'money', money: 'equipment' } },
      { label: t('Add equipment'), group: money, words: 'money gear new costing', cmd: { k: 'add_gear', tab: 'money', money: 'equipment' } },
      { label: t('Changes'), group: money, words: 'money change log audit who changed edits history investors', cmd: { k: 'tab', tab: 'money', money: 'changes' } },
      { label: t('Setup'), group: money, words: 'staff accounts roles products packages membership price discount promo codes reports emails alerts backup health', cmd: { k: 'tab', tab: 'money', money: 'setup' } },
      { label: t('Discount codes'), group: money, words: 'promo code discount voucher', cmd: { k: 'tab', tab: 'money', money: 'setup' } },
      { label: t('Staff accounts'), group: money, words: 'staff desk login role invite', cmd: { k: 'tab', tab: 'money', money: 'setup' } },
    );
    return items;
  }, [tabs, owner]);

  // people names, a moment after typing stops
  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) { setPeople([]); return; }
    const id = setTimeout(() => {
      api.rpc<{ name: string; email: string | null }[]>('search_contacts', { p_club: club.id, p_q: s })
        .then((r) => setPeople(r.slice(0, 4)), () => setPeople([]));
    }, 220);
    return () => clearTimeout(id);
  }, [q, club.id]);

  const s = q.trim().toLowerCase();
  const score = (it: Item) => {
    const l = it.label.toLowerCase();
    if (l.startsWith(s)) return 0;
    if (l.split(/\s+/).some((w) => w.startsWith(s))) return 1;
    if ((it.words ?? '').split(/\s+/).some((w) => w.startsWith(s))) return 2;
    if (l.includes(s)) return 3;
    return 9;
  };
  const list: Item[] = !s ? base.slice(0, 8) : [
    ...base.map((it) => ({ it, sc: score(it) })).filter((x) => x.sc < 9).sort((a, b) => a.sc - b.sc).map((x) => x.it),
    ...(/^[a-z0-9]{5,8}$/i.test(q.trim()) ? [{ label: t('Find booking {code}', { code: q.trim().toUpperCase() }), group: t('Bookings'), cmd: { k: 'find', v: q.trim().toUpperCase(), tab: 'board' as Tab } }] : []),
    ...people.map((p) => ({ label: p.name || p.email || '—', group: t('People'), cmd: { k: 'people', v: p.name || p.email || '', tab: 'members' as Tab } })),
  ].slice(0, 9);
  const pick = list[Math.min(hi, list.length - 1)];
  // grey completion: the rest of the top label when it starts with what's typed
  const ghost = s && pick && pick.label.toLowerCase().startsWith(s) ? pick.label.slice(q.length) : '';

  useEffect(() => { setHi(0); }, [q]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = /input|textarea|select/i.test((e.target as HTMLElement)?.tagName ?? '');
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); box.current?.focus(); setOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function go(it?: Item) {
    if (!it) return;
    onRun(it.cmd);
    setQ(''); setOpen(false); box.current?.blur();
  }

  return (
    <div className="dsearch" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <div className="dsearch-field">
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <span className="dsearch-ghost" aria-hidden><span>{q}</span>{ghost}</span>
        <input ref={box} value={q} placeholder={t('Go to…')} aria-label={t('Search the desk')} role="combobox" aria-expanded={open} aria-controls="dsearch-list" aria-autocomplete="both"
          onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(h + 1, list.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
            else if ((e.key === 'Tab' || (e.key === 'ArrowRight' && (e.target as HTMLInputElement).selectionStart === q.length)) && ghost) { e.preventDefault(); setQ(pick.label); }
            else if (e.key === 'Enter') { e.preventDefault(); go(pick); }
            else if (e.key === 'Escape') { setOpen(false); box.current?.blur(); }
          }} />
        <kbd>/</kbd>
      </div>
      {open && list.length > 0 && (
        <div className="dsearch-list" id="dsearch-list" role="listbox">
          {list.map((it, i) => (
            <button key={it.group + it.label + i} type="button" role="option" aria-selected={i === hi} className="dsearch-item"
              onMouseEnter={() => setHi(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => go(it)}>
              <span>{it.label}</span><small>{it.group}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
