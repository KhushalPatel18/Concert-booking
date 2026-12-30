import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMyBookings } from './api.js';
import DiscoveryPage from './components/DiscoveryPage.jsx';
import ConcertDetailPage from './components/ConcertDetailPage.jsx';
import MyTickets from './components/MyTickets.jsx';
import AdminDashboard from './components/AdminDashboard.jsx';
import AccountMenu from './components/AccountMenu.jsx';
import Toast from './components/Toast.jsx';
import { BrandMark, Footer } from './components/ui.jsx';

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

  const handleOpenConcert = useCallback((slug, showId = null) => {
    const query = showId ? `?show=${encodeURIComponent(showId)}` : '';
    navigate(`/concerts/${encodeURIComponent(slug)}${query}`);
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
        <section className="empty-state">
          <h3>Sign in to view your tickets</h3>
          <p>Your confirmed bookings and digital tickets are private to your account.</p>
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
        <MyTickets
          bookings={myBookings}
          isLoading={isLoadingBookings}
          error={bookingsError}
          activeUser={user.fullName}
          onRefresh={loadBookings}
          onBackToConcerts={() => navigate('/')}
        />
      );
    }
  } else if (parsed.view === 'admin') {
    if (!user || user.role !== 'admin') {
      content = (
        <section className="empty-state">
          <h3>Administrator access required</h3>
          <p>
            {user
              ? 'Your account does not have permission to view the admin dashboard.'
              : 'Log in with an administrator account to manage concerts, shows, and bookings.'}
          </p>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => navigate('/')}>
            Back to events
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
    <div className="app-shell">
      <header className="site-header no-print">
        <div className="site-header__inner">
          <button type="button" className="brand-btn" onClick={() => navigate('/')}>
            <BrandMark size={24} />
            <span className="brand-wordmark">Encore</span>
          </button>

          <nav className="site-nav" aria-label="Primary navigation">
            <button
              type="button"
              className={`nav-link ${parsed.view === 'discover' || parsed.view === 'concert' ? 'nav-link--active' : ''}`}
              onClick={() => navigate('/')}
            >
              Events
            </button>
            {user ? (
              <button
                type="button"
                className={`nav-link ${parsed.view === 'tickets' ? 'nav-link--active' : ''}`}
                onClick={() => navigate('/tickets')}
              >
                My Tickets ({myBookings.length})
              </button>
            ) : null}
            {user?.role === 'admin' ? (
              <button
                type="button"
                className={`nav-link ${parsed.view === 'admin' ? 'nav-link--active' : ''}`}
                onClick={() => navigate('/admin')}
              >
                Admin
              </button>
            ) : null}
          </nav>

          <div className="header-actions">
            {parsed.view === 'concert' ? (
              <span className={`status-pill ${isLive ? 'status-pill--live' : 'status-pill--offline'}`}>
                <span className="status-pill__dot" aria-hidden="true" />
                {isLive ? 'Live' : 'Syncing'}
              </span>
            ) : null}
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
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => navigate('/login', { returnTo: route, showId: null, seatIds: [] })}
                >
                  Log in
                </button>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  onClick={() => navigate('/signup', { returnTo: route, showId: null, seatIds: [] })}
                >
                  Sign up
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <Toast key={toast?.id ?? 'none'} toast={toast} onDismiss={dismissToast} />
      <main className="main-container">{content}</main>
      <Footer onNavigate={(path) => navigate(path)} isSignedIn={Boolean(user)} />
    </div>
  );
}
