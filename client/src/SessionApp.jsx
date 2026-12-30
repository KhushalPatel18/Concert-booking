import { useCallback, useEffect, useRef, useState } from 'react';
import { authRequest, fetchSession } from './api.js';
import { clearAllPendingKeys } from './idempotency.js';
import BookingApp from './App.jsx';
import AuthPage from './components/AuthPage.jsx';

function currentRoute() {
  return window.location.pathname + window.location.search;
}

export default function SessionApp() {
  const [session, setSession] = useState(null);
  const [route, setRoute] = useState(currentRoute);
  const [error, setError] = useState('');
  const channel = useRef(null);
  const returnState = useRef({ returnTo: '/', showId: null, seatIds: [] });
  const generation = useRef(0);
  const activeUser = useRef(null);

  const navigate = useCallback((path, intent = null, { replace = false } = {}) => {
    if (intent && typeof intent === 'object') {
      returnState.current = {
        returnTo: intent.returnTo || '/',
        showId: intent.showId || null,
        seatIds: Array.isArray(intent.seatIds) ? intent.seatIds : [],
      };
    }
    if (replace) {
      window.history.replaceState(null, '', path);
    } else {
      window.history.pushState(null, '', path);
    }
    setRoute(path);
  }, []);

  function clearPrivateState() {
    clearAllPendingKeys();
    returnState.current = { returnTo: '/', showId: null, seatIds: [] };
    activeUser.current = null;
  }

  const refresh = useCallback(async (invalidate = false) => {
    const request = ++generation.current;
    if (invalidate) {
      setSession(null);
      clearPrivateState();
    }
    try {
      const next = await fetchSession(invalidate);
      if (generation.current !== request) return;
      if (activeUser.current && activeUser.current !== next.user?.id) clearPrivateState();
      activeUser.current = next.user?.id;
      setSession(next);
      setError('');
    } catch {
      if (generation.current !== request) return;
      setSession(null);
      setError('Could not check your session. Please try again.');
    }
  }, []);

  useEffect(() => {
    const invalidate = () => refresh(true);
    const check = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const onBack = () => setRoute(currentRoute());
    const onShow = (event) => { if (event.persisted) invalidate(); };
    if ('BroadcastChannel' in window) {
      channel.current = new BroadcastChannel('concert-session');
      channel.current.onmessage = invalidate;
    }
    refresh();
    const timer = setInterval(check, 30000);
    window.addEventListener('session-changed', invalidate);
    window.addEventListener('popstate', onBack);
    window.addEventListener('pageshow', onShow);
    document.addEventListener('visibilitychange', check);
    return () => {
      generation.current++;
      clearInterval(timer);
      channel.current?.close();
      window.removeEventListener('session-changed', invalidate);
      window.removeEventListener('popstate', onBack);
      window.removeEventListener('pageshow', onShow);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh]);

  function loggedIn(next) {
    generation.current++;
    clearAllPendingKeys();
    activeUser.current = next.user.id;
    setSession(next);
    const target = returnState.current?.returnTo || '/';
    window.history.replaceState(null, '', target);
    setRoute(target);
    channel.current?.postMessage('changed');
  }

  async function logout() {
    await authRequest('logout', session.csrfToken);
    window.history.replaceState(null, '', '/');
    setRoute('/');
    channel.current?.postMessage('changed');
    await refresh(true);
  }

  const pathname = route.split('?')[0];

  if (!session) {
    return (
      <main className="session-status" role="status">
        {error || 'Checking session…'}
        {error && <button className="btn btn--primary" onClick={() => refresh()}>Retry</button>}
      </main>
    );
  }

  if (!session.user && (pathname === '/login' || pathname === '/signup')) {
    return (
      <AuthPage
        mode={pathname.slice(1)}
        csrfToken={session.csrfToken}
        returnTo={returnState.current.returnTo}
        navigate={navigate}
        onLogin={loggedIn}
      />
    );
  }

  // Remount the whole private tree when the session changes, including in another tab.
  return (
    <BookingApp
      key={session.csrfToken}
      session={session}
      route={route}
      navigate={navigate}
      initialSelection={returnState.current}
      onLogout={logout}
    />
  );
}
