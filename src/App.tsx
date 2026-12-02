import { Component, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { Loading, ErrorBox, Sheet, Wordmark } from './components/Sheet';
import { SignIn } from './components/SignIn';
import { AppProvider, useApp } from './ctx';
import { errText, useHash, type Club } from './lib';
import { lang, setLang, t } from './i18n';
import { Desk } from './pages/Desk';
import { Help } from './pages/Help';
import { Rate } from './pages/Rate';
import { Home } from './pages/Home';
import { MyBookings } from './pages/MyBookings';
import { Privacy } from './pages/Privacy';

export default function App() {
  const [club, setClub] = useState<Club | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = () => { setErr(null); api.rpc<Club>('club_info').then(setClub, setErr); };
  useEffect(load, []);
  if (err) return <div className="wrap section"><ErrorBox text={errText(err)} onRetry={load} /></div>;
  if (!club) return <div className="wrap" style={{ paddingTop: '30vh' }}><Loading label={t('Opening the courts')} /></div>;
  return <AppProvider club={club}><Shell /></AppProvider>;
}

function Shell() {
  const { club, me } = useApp();
  const [route] = useHash();
  const [signIn, setSignIn] = useState(false);
  const staff = me?.role === 'staff' || me?.role === 'owner';
  const page = route.startsWith('/me') ? 'me' : route.startsWith('/desk') ? 'desk' : route.startsWith('/privacy') ? 'privacy' : route.startsWith('/help') ? 'help' : route.startsWith('/rate/') ? 'rate' : 'home';
  useEffect(() => { document.title = ({ home: `${club.name} · ${t('Book a court')}`, me: `${t('My bookings')} · ${club.name}`, desk: `${t('Desk')} · ${club.name}`, privacy: `${t('Privacy')} · ${club.name}`, help: `${t('Help & FAQ')} · ${club.name}`, rate: `${t('Rate your game')} · ${club.name}` } as Record<string, string>)[page]; }, [page, club.name]);

  return (
    <>
      {api.mode === 'demo' && (
        <div className="demo-banner">
          {t('Demo · runs in your browser')} ·{' '}
          <button className="link" style={{ fontSize: 'inherit' }}
            onClick={async () => { await api.reset?.(); location.hash = '/'; location.reload(); }}>{t('Reset')}</button>
        </div>
      )}
      <header className="top dark">
        <div className="wrap nav">
          <a className="brand" href="#/" aria-label={`${club.name} home`}><Wordmark name={club.name} /></a>
          <nav className="navlinks" aria-label={t('Main')}>
            <a href="#/" aria-current={page === 'home' ? 'page' : undefined}>{t('Book')}</a>
            <a href="#/me" aria-current={page === 'me' ? 'page' : undefined}>{t('My bookings')}</a>
            {staff && <a href="#/desk" aria-current={page === 'desk' ? 'page' : undefined}>{t('Desk')}</a>}
            <a href="#/help" aria-current={page === 'help' ? 'page' : undefined}>{t('Help & FAQ')}</a>
          </nav>
          <button className="btn sm ghost lang" onClick={() => setLang(lang === 'tl' ? 'en' : 'tl')}
            aria-label={lang === 'tl' ? 'Switch to English' : 'Lumipat sa Tagalog'}>{lang === 'tl' ? 'EN' : 'TL'}</button>
          {me?.profile
            ? <button className="btn sm ghost" onClick={() => api.signOut()} title={me.contact?.email}>{t('Sign out')}</button>
            : <button className="btn sm primary" onClick={() => setSignIn(true)}>{t('Sign in')}</button>}
        </div>
      </header>
      <main>
        <Guard key={page}>
          {page === 'home' && <Home />}
          {page === 'me' && <MyBookings />}
          {page === 'desk' && <Desk />}
          {page === 'privacy' && <Privacy />}
          {page === 'help' && <Help />}
          {page === 'rate' && <Rate />}
        </Guard>
      </main>
      <footer>
        <div className="wrap spread">
          <span className="row" style={{ gap: 14 }}><Wordmark name={club.name} small /><span>© {new Date().getFullYear()}</span>{club.address && <span className="tiny">{club.address}</span>}</span>
          <span className="row" style={{ gap: 18 }}><a href="#/help">{t('Help & FAQ')}</a><a href="#/privacy">{t('Privacy')}</a>{api.mode === 'demo' && !staff && <span className="tiny">{t('Desk demo')}: desk@club.test</span>}</span>
        </div>
      </footer>
      {signIn && <Sheet onClose={() => setSignIn(false)} title={t('Sign in')}><SignIn onDone={() => setSignIn(false)} /></Sheet>}
    </>
  );
}

/** A crash in one page shows a retry box instead of blanking the whole site. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.error(e); }
  render() {
    return this.state.failed
      ? <div className="wrap section"><ErrorBox text={t('Something went wrong on this page.')} onRetry={() => this.setState({ failed: false })} /></div>
      : this.props.children;
  }
}
