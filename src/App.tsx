import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { NameGate } from './components/NameGate';
import { ChevronLeftIcon, PersonIcon, PlusCircleIcon, TrophyIcon } from './components/Icons';
import { ProfilePage } from './pages/ProfilePage';
import { NotifyGate, useNotifyGate } from './components/NotifyGate';
import { useInbox } from './hooks/useInbox';
import { useBank } from './hooks/useBank';
import { InvitePage } from './pages/InvitePage';
import { InstallGate } from './components/InstallGate';
import { isInstalled, takePendingPath } from './lib/install';
import { Suspense, useEffect, useRef, useState } from 'react';
import { lazyPage } from './lib/lazyPage';
import { startFresh } from './lib/push/inbox';
import { joinGroupByCode } from './lib/groupJoin';
import { ContestPage } from './pages/ContestPage';
import { HomePage } from './pages/HomePage';
import { useSession } from './state/SessionContext';

// Screens most people open rarely (or never) load when first opened, so the
// app itself opens on less code. Home, contests, invites and Profile stay in.
const AdminPage = lazyPage(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })));
const ContestBuilderPage = lazyPage(() =>
  import('./pages/ContestBuilderPage').then((m) => ({ default: m.ContestBuilderPage })),
);
const ContestLivePage = lazyPage(() => import('./pages/ContestLivePage').then((m) => ({ default: m.ContestLivePage })));
const NotificationsPage = lazyPage(() =>
  import('./pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage })),
);
const InboxPage = lazyPage(() => import('./pages/InboxPage').then((m) => ({ default: m.InboxPage })));
const BankPage = lazyPage(() => import('./pages/BankPage').then((m) => ({ default: m.BankPage })));

/** Screens that sit on the tab bar, rather than being somewhere you go into. */
const TOP_LEVEL = new Set(['/', '/me']);

/**
 * The site only runs as an installed app. In a browser tab it shows the
 * install screen and nothing else. Watched rather than read once, since the
 * answer can change without a reload.
 */
function useInstalled(): boolean {
  const [installed, setInstalled] = useState(isInstalled);
  useEffect(() => {
    const queries = ['standalone', 'fullscreen', 'minimal-ui'].map((mode) =>
      window.matchMedia(`(display-mode: ${mode})`),
    );
    const update = () => setInstalled(isInstalled());
    queries.forEach((query) => query.addEventListener('change', update));
    return () => queries.forEach((query) => query.removeEventListener('change', update));
  }, []);
  return installed;
}

export function App() {
  const installed = useInstalled();
  if (!installed) return <InstallGate />;
  return <InstalledApp />;
}

function InstalledApp() {
  const { identity, saveName, ready, personKey, uid } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const inAdmin = location.pathname.startsWith('/admin');
  const topLevel = TOP_LEVEL.has(location.pathname);
  const base = import.meta.env.BASE_URL || '/';
  const inbox = useInbox(personKey);
  const { unread } = inbox;
  // First time this person is in the app: no backlog of stale notifications.
  const freshStarted = useRef(false);
  useEffect(() => {
    if (!personKey || !ready || inbox.started !== false || freshStarted.current) return;
    freshStarted.current = true;
    void startFresh(personKey, inbox.raw ?? {}, inbox.lastReadAt).catch(() => undefined);
  }, [personKey, ready, inbox.started, inbox.raw, inbox.lastReadAt]);
  // Money still open either way: a green dot on Profile, kept off the app icon.
  const { open: bankOpen } = useBank(uid, personKey);

  // The number on the Home Screen icon is how many notifications are unread
  // in the app, so it means the same thing outside the app as inside it.
  //
  // Set again whenever the app comes to the front, not only when the count
  // changes: a notification that arrived while it was in the background raised
  // the badge from outside, and the count here may not have moved since.
  useEffect(() => {
    const nav = navigator as Navigator & {
      setAppBadge?: (count: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    const apply = () => {
      if (document.visibilityState !== 'visible') return;
      if (unread > 0) nav.setAppBadge?.(unread).catch(() => undefined);
      else nav.clearAppBadge?.().catch(() => undefined);
    };
    apply();
    // A push while the app is open raises the badge too; put it back.
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: string } | null)?.type === 'push') window.setTimeout(apply, 300);
    };
    document.addEventListener('visibilitychange', apply);
    window.addEventListener('focus', apply);
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => {
      document.removeEventListener('visibilitychange', apply);
      window.removeEventListener('focus', apply);
      navigator.serviceWorker?.removeEventListener('message', onMessage);
    };
  }, [unread]);

  // A tapped notification, with the app already open: go where it points.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type !== 'open' || !data.url) return;
      try {
        const target = new URL(data.url, window.location.href);
        const root = base.endsWith('/') ? base : `${base}/`;
        const path = target.pathname.startsWith(root) ? `/${target.pathname.slice(root.length)}` : target.pathname;
        navigate(`${path}${target.search}`);
      } catch {
        // A malformed link: stay where they are.
      }
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, [navigate, base]);

  // Notifications are required: until they are on, this screen is the app.
  const notify = useNotifyGate(personKey, Boolean(identity && ready));
  // A group's QR link that reached the installed app (Android carries the
  // link over from the browser): join the group here too.
  useEffect(() => {
    if (!ready || !personKey) return;
    const params = new URLSearchParams(location.search);
    const code = params.get('group');
    if (!code) return;
    void joinGroupByCode(code, personKey).finally(() => {
      params.delete('group');
      navigate({ pathname: location.pathname, search: params.toString() ? `?${params}` : '' }, { replace: true });
    });
  }, [ready, personKey, location.search, location.pathname, navigate]);

  // A link opened in the browser before installing: go where it was going.
  useEffect(() => {
    if (!ready) return;
    const pending = takePendingPath();
    if (pending) navigate(pending, { replace: true });
  }, [ready, navigate]);

  // The admin area stays reachable regardless, so it can never lock Jaren out.
  if (identity && ready && !inAdmin && !['ok', 'checking'].includes(notify.state)) {
    return <NotifyGate state={notify.state} error={notify.error} onTurnOn={notify.turnOn} onRecheck={notify.recheck} />;
  }

  return (
    <div className={`app${topLevel ? ' has-tabbar' : ''}`}>
      <header className="appbar">
        {topLevel ? null : (
          <button
            type="button"
            className="appbar__back"
            aria-label="Back"
            onClick={() => {
              // Back where they came from when there is somewhere to go back to;
              // a link opened straight from a notification has no history.
              // Straight out of creating a contest, Back means home, not the builder.
              const fromCreate = (location.state as { fromCreate?: boolean } | null)?.fromCreate === true;
              if (fromCreate) navigate('/', { replace: true });
              else if (window.history.state && window.history.state.idx > 0) navigate(-1);
              else navigate('/');
            }}
          >
            <ChevronLeftIcon />
          </button>
        )}
        <Link to="/" className="appbar__brand" aria-label="Jaren's Fantasy Contests — home">
          <img src={`${base}wordmark-white.png`} alt="Jaren's Fantasy Contests" />
        </Link>
      </header>

      {/* Who is playing decides what every page below reads and writes, so the
          app waits on it rather than loading one person's contests and then
          another's. The admin area belongs to nobody in particular. */}
      {!ready && !inAdmin ? (
        <div className="page">
          <div className="empty">Loading…</div>
        </div>
      ) : (
      <Suspense
        fallback={
          <div className="page">
            <div className="empty">Loading…</div>
          </div>
        }
      >
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/new" element={<ContestBuilderPage />} />
        <Route path="/invite/:contestId" element={<InvitePage />} />
        <Route path="/contest/:contestId" element={<ContestPage />} />
        <Route path="/contest/:contestId/edit" element={<ContestBuilderPage />} />
        <Route path="/contest/:contestId/live" element={<ContestLivePage />} />
        <Route path="/me" element={<ProfilePage />} />
        <Route path="/me/notifications" element={<NotificationsPage />} />
        <Route path="/me/inbox" element={<InboxPage />} />
        <Route path="/me/bank" element={<BankPage />} />
        <Route path="/admin" element={<AdminPage />} />
        {/* Where contest management used to live. */}
        <Route path="/admin/new" element={<Navigate to="/new" replace />} />
        <Route path="/admin/contest/:contestId" element={<ContestRedirect suffix="edit" />} />
        <Route path="/admin/live/:contestId" element={<ContestRedirect suffix="live" />} />
        <Route
          path="*"
          element={
            <div className="page">
              <div className="empty">
                Page not found. <Link to="/">Back to contests</Link>
              </div>
            </div>
          }
        />
      </Routes>
      </Suspense>
      )}

      {topLevel ? (
        <nav className="tabbar" aria-label="Main">
          <NavLink to="/" end className={({ isActive }) => `tabbar__item${isActive ? ' tabbar__item--on' : ''}`}>
            <TrophyIcon />
            Contests
          </NavLink>
          <NavLink to="/new" className="tabbar__item">
            <PlusCircleIcon />
            Create
          </NavLink>
          <NavLink to="/me" className={({ isActive }) => `tabbar__item${isActive ? ' tabbar__item--on' : ''}`}>
            <span className="tabbar__icon">
              <PersonIcon />
              {unread > 0 ? <span className="tabbar__dot" aria-label={`${unread} unread`} /> : null}
              {bankOpen > 0 ? (
                <span className="tabbar__dot tabbar__dot--money" aria-label={`${bankOpen} payments open`} />
              ) : null}
            </span>
            Profile
          </NavLink>
        </nav>
      ) : null}

      {/* Name is required to play, but the settings area does not need one. */}
      {!identity && !inAdmin ? <NameGate onSave={saveName} /> : null}

    </div>
  );
}

function ContestRedirect({ suffix }: { suffix: string }) {
  const { contestId } = useParams<{ contestId: string }>();
  return <Navigate to={contestId ? `/contest/${contestId}/${suffix}` : '/'} replace />;
}
