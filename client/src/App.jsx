import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMyBookings } from './api.js';
import DiscoveryPage from './components/DiscoveryPage.jsx';
import ConcertDetailPage from './components/ConcertDetailPage.jsx';
import MyTickets from './components/MyTickets.jsx';
import AdminDashboard from './components/AdminDashboard.jsx';
import AccountMenu from './components/AccountMenu.jsx';
import Toast from './components/Toast.jsx';

function parseRoute(route) {
  const [pathname, search = ''] = route.split('?');
  const params = new URLSearchParams(search);
  const concertMatch = pathname.match(/^\/concerts\/([^/]+)$/);
  if (concertMatch) {
    return {
      view: 'concert',
      slug: decodeURIComponent(concertMatch[1]),
      showId: params.get('show') || null,
    };
  }
  if (pathname === '/tickets') return { view: 'tickets' };
  if (pathname === '/admin') return { view: 'admin' };
  return { view: 'discover' };
}

export default function BookingApp({ session, route, navigate, initialSelection, onLogout }) {
  const user = session.user;
  const parsed = parseRoute(route);
  const [myBookings, setMyBookings] = useState([]);
  const [bookingsError, setBookingsError] = useState(null);
  const [isLoadingBookings, setIsLoadingBookings] = useState(false);
  const [isLive, setIsLive] = useState(false);
  const [toast, setToast] = useState(null);

  const toastSeqRef = useRef(0);
  const showToast = useCallback((kind, text) => {
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, kind, text });
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  const loadBookings = useCallback(async () => {
    if (!user) return;
    setIsLoadingBookings(true);
    try {
      const data = await fetchMyBookings();
      setMyBookings(Array.isArray(data.bookings) ? data.bookings : []);
      setBookingsError(null);
    } catch (err) {
      setBookingsError(err?.message || 'Unable to load your tickets.');
    } finally {
      setIsLoadingBookings(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) loadBookings();
  }, [user?.id, parsed.view, loadBookings]);

  const handleOpenConcert = useCallback((slug) => {
    navigate(`/concerts/${encodeURIComponent(slug)}`);
  }, [navigate]);

  const handleSelectShowUrl = useCallback((slug, showId) => {
    navigate(`/concerts/${encodeURIComponent(slug)}?show=${encodeURIComponent(showId)}`, null, { replace: true });
  }, [navigate]);

  let content;
  if (parsed.view === 'concert') {
    content = (
      <ConcertDetailPage
        session={session}
        slug={parsed.slug}
        requestedShowId={parsed.showId}
        initialSelection={initialSelection}
        myBookings={myBookings}
        onReloadBookings={loadBookings}
        onBackToConcerts={() => navigate('/')}
        onRequireLogin={(intent) => navigate('/login', intent)}
        onOpenTickets={() => navigate('/tickets')}
        onSelectShowUrl={handleSelectShowUrl}
        onLiveChange={setIsLive}
        showToast={showToast}
      />
    );
  } else if (parsed.view === 'tickets') {
    if (!user) {
      content = (
        <section className="panel empty-state">
          <h2 className="panel__title">Sign in to view your tickets</h2>
          <p className="panel__empty">Your confirmed bookings and digital tickets are private to your account.</p>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => navigate('/login', { returnTo: '/tickets', showId: null, seatIds: [] })}
          >
            Log in
          </button>
        </section>
      );
    } else {
      content = (
        <main>
          <MyTickets
            bookings={myBookings}
            isLoading={isLoadingBookings}
            error={bookingsError}
            activeUser={user.fullName}
            onRefresh={loadBookings}
            onBackToConcerts={() => navigate('/')}
          />
        </main>
      );
    }
  } else if (parsed.view === 'admin') {
    if (!user || user.role !== 'admin') {
      content = (
        <section className="panel empty-state">
          <h2 className="panel__title">Administrator access required</h2>
          <p className="panel__empty">
            {user
              ? 'Your account does not have permission to view the admin dashboard.'
              : 'Log in with an administrator account to manage concerts, shows, and bookings.'}
          </p>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => navigate('/')}>
            Back to concerts
          </button>
        </section>
      );
    } else {
      content = <AdminDashboard session={session} showToast={showToast} />;
    }
  } else {
    content = <DiscoveryPage onOpenConcert={handleOpenConcert} />;
  }

  return (
    <div className="app">
      <header className="header no-print">
        <div className="header__brand">
          <button type="button" className="header__brand-link" onClick={() => navigate('/')}>
            <h1 className="header__title">Concert Booking</h1>
          </button>
          {parsed.view === 'concert' ? (
            <span className={`status-pill ${isLive ? 'status-pill--live' : 'status-pill--offline'}`}>
              <span className="status-pill__dot" aria-hidden="true" />
              {isLive ? 'Live' : 'Reconnecting...'}
            </span>
          ) : null}
        </div>

        <nav className="nav-tabs" aria-label="Primary views">
          <button
            type="button"
            className={`nav-tabs__btn ${parsed.view === 'discover' || parsed.view === 'concert' ? 'nav-tabs__btn--active' : ''}`}
            onClick={() => navigate('/')}
          >
            Concerts
          </button>
          {user ? (
            <button
              type="button"
              className={`nav-tabs__btn ${parsed.view === 'tickets' ? 'nav-tabs__btn--active' : ''}`}
              onClick={() => navigate('/tickets')}
            >
              My tickets ({myBookings.length})
            </button>
          ) : null}
          {user?.role === 'admin' ? (
            <button
              type="button"
              className={`nav-tabs__btn ${parsed.view === 'admin' ? 'nav-tabs__btn--active' : ''}`}
              onClick={() => navigate('/admin')}
            >
              Admin
            </button>
          ) : null}
        </nav>

        <div className="header__user">
          {user ? (
            <AccountMenu
              user={user}
              onTickets={() => navigate('/tickets')}
              onAdmin={() => navigate('/admin')}
              disabled={false}
              onLogout={onLogout}
            />
          ) : (
            <>
              <button className="btn btn--secondary" onClick={() => navigate('/login', { returnTo: route, showId: null, seatIds: [] })}>
                Log in
              </button>
              <button className="btn btn--primary" onClick={() => navigate('/signup', { returnTo: route, showId: null, seatIds: [] })}>
                Sign up
              </button>
            </>
          )}
        </div>
      </header>

      <Toast key={toast?.id ?? 'none'} toast={toast} onDismiss={dismissToast} />
      {content}
    </div>
  );
}
