// English / Tagalog. English text is the key: t('Book a court') → 'Mag-book ng court' in Tagalog.
// {name} placeholders are filled from vars. Switching language reloads the page (simple and complete).
import { TL } from './tl';
import { TL_DESK } from './tl-desk';
import { TL_MORE } from './tl-more';
import { TL_MONEY } from './tl-money';
import { TL_BASICS } from './tl-basics';

export type Lang = 'en' | 'tl';
export const lang: Lang = (() => {
  try { const v = localStorage.getItem('lang'); if (v === 'tl' || v === 'en') return v; } catch { /* private mode */ }
  return 'en';
})();
export const LOCALE = lang === 'tl' ? 'fil-PH' : 'en-PH';
if (typeof document !== 'undefined') document.documentElement.lang = lang === 'tl' ? 'fil' : 'en';

export function setLang(l: Lang) {
  try { localStorage.setItem('lang', l); } catch { /* ignore */ }
  location.reload();
}

const DICT: Record<string, string> = { ...TL, ...TL_DESK, ...TL_MORE, ...TL_MONEY, ...TL_BASICS };
const missing = new Set<string>();

export function t(en: string, vars?: Record<string, string | number>): string {
  let s = en;
  if (lang === 'tl') {
    s = DICT[en] ?? en;
    if (import.meta.env.DEV && !(en in DICT) && !missing.has(en)) { missing.add(en); console.warn('[tl] missing:', JSON.stringify(en)); }
  }
  return vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? '')) : s;
}
