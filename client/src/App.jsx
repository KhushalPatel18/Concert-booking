import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiRequestError,
  fetchMyBookings,
  holdSeats,
  payHold,
  releaseHold,
  resetAllSeatsApi,
  suggestBestSeats,
} from './api.js';
import { clearAllPendingKeys, clearPendingKeysForUser } from './idempotency.js';
import { useSeats } from './hooks/useSeats.js';
import UserPicker from './components/UserPicker.jsx';
import SeatGrid from './components/SeatGrid.jsx';
import BookingPanel from './components/BookingPanel.jsx';
import MyTickets from './components/MyTickets.jsx';
import LiveStats from './components/LiveStats.jsx';
import Toast from './components/Toast.jsx';

// Must match MAX_SEATS_PER_HOLD on the server (server/config.js).
const MAX_SEATS_PER_HOLD = 6;
const VALID_USERS = new Set(['user1', 'user2', 'user3', 'user4', 'user5']);
const SESSION_USER_KEY = 'concert_seat_booking_user';

function getInitialUser() {
  const urlUser = new URLSearchParams(window.location.search).get('user');
  if (urlUser && VALID_USERS.has(urlUser)) {
    sessionStorage.setItem(SESSION_USER_KEY, urlUser);
    return urlUser;
  }
  const storedUser = sessionStorage.getItem(SESSION_USER_KEY);
  if (storedUser && VALID_USERS.has(storedUser)) {
    return storedUser;
  }
  sessionStorage.setItem(SESSION_USER_KEY, 'user1');
  return 'user1';
}

export default function App() {
  const [activeUser, setActiveUser] = useState(getInitialUser);
  const [activeTab, setActiveTab] = useState('book'); // 'book' | 'tickets'
  const [selectedSeatIds, setSelectedSeatIds] = useState([]);
  const [suggestedSeatIds, setSuggestedSeatIds] = useState(null);
  const [isSuggesting, setIsSuggesting] = useState(false);
  const [bookingReceipt, setBookingReceipt] = useState(null);
  const [myBookings, setMyBookings] = useState([]);
  const [bookingsError, setBookingsError] = useState(null);
  const [isLoadingBookings, setIsLoadingBookings] = useState(false);
  const [inFlight, setInFlight] = useState(false);
  const [toast, setToast] = useState(null);

  const { seats, clockOffset, isLive, isLoading, refetchNow } = useSeats(activeUser);

  const selectedRef = useRef(selectedSeatIds);
  selectedRef.current = selectedSeatIds;

  const toastSeqRef = useRef(0);
  const showToast = useCallback((kind, text) => {
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, kind, text });
  }, []);

  const dismissToast = useCallback(() => {
    setToast(null);
  }, []);

  const loadBookings = useCallback(async (user) => {
    setIsLoadingBookings(true);
    try {
      const data = await fetchMyBookings(user);
      setMyBookings(Array.isArray(data.bookings) ? data.bookings : []);
      setBookingsError(null);
    } catch (err) {
      setBookingsError(err?.message || 'Unable to load your tickets.');
    } finally {
      setIsLoadingBookings(false);
    }
  }, []);

  // Load user's bought tickets on initial mount, user switch, and whenever My tickets tab opens.
  useEffect(() => {
    loadBookings(activeUser);
  }, [activeUser, activeTab, loadBookings]);

  // Derive active hold strictly from server seat data so page reloads restore state.
  const activeHold = useMemo(() => {
    const mySeats = seats.filter((s) => s.mine);
    if (mySeats.length === 0) {
      return null;
    }
    return {
      holdId: mySeats[0].holdId,
      expiresAt: mySeats[0].expiresAt,
      seats: mySeats,
      totalPaise: mySeats.reduce((sum, s) => sum + s.pricePaise, 0),
    };
  }, [seats]);

  const selectedSet = useMemo(() => new Set(selectedSeatIds), [selectedSeatIds]);

  const mySoldSeatSet = useMemo(() => {
    const set = new Set();
    for (const booking of myBookings) {
      for (const id of booking.seatIds || []) {
        set.add(id);
      }
    }
    return set;
  }, [myBookings]);

  const soldSeats = useMemo(
    () => seats.filter((s) => s.status === 'SOLD'),
    [seats]
  );

  const selectedSeats = useMemo(() => {
    if (selectedSeatIds.length === 0) return [];
    const seatMap = new Map(seats.map((s) => [s.id, s]));
    return selectedSeatIds.map((id) => seatMap.get(id)).filter(Boolean);
  }, [seats, selectedSeatIds]);

  // Hide the finder suggestion note if its seats are taken or changed before Hold.
  const suggestionNote = useMemo(() => {
    if (!suggestedSeatIds || suggestedSeatIds.length === 0) {
      return null;
    }
    if (
      selectedSeatIds.length !== suggestedSeatIds.length ||
      !suggestedSeatIds.every((id) => selectedSet.has(id))
    ) {
      return null;
    }
    return `Suggested best ${suggestedSeatIds.length} adjacent seat(s): ${suggestedSeatIds.join(', ')}. Press Hold seats to lock them.`;
  }, [suggestedSeatIds, selectedSeatIds.length, selectedSet]);

  // If a locally selected seat becomes unavailable on an update, prune it and notify the user.
  useEffect(() => {
    if (selectedRef.current.length === 0 || seats.length === 0) {
      return;
    }
    const statusById = new Map(seats.map((s) => [s.id, s.status]));
    const removed = [];
    const kept = [];

    for (const id of selectedRef.current) {
      if (statusById.get(id) === 'AVAILABLE') {
        kept.push(id);
      } else {
        removed.push(id);
      }
    }

    if (removed.length > 0) {
      setSelectedSeatIds(kept);
      setSuggestedSeatIds(null);
      showToast(
        'error',
        `Seat(s) ${removed.join(', ')} were just taken and removed from your selection.`
      );
    }
  }, [seats, showToast]);

  const handleSelectUser = useCallback(
    (nextUser) => {
      clearPendingKeysForUser(activeUser);
      sessionStorage.setItem(SESSION_USER_KEY, nextUser);
      setActiveUser(nextUser);
      setSelectedSeatIds([]);
      setSuggestedSeatIds(null);
      setBookingReceipt(null);
      setMyBookings([]);
      setToast(null);
    },
    [activeUser]
  );

  // Kept stable with a ref so React.memo on Seat avoids re-rendering 500 buttons on updates.
  const handleToggleSeat = useCallback(
    (seatId) => {
      setBookingReceipt(null);
      setSuggestedSeatIds(null);
      const current = selectedRef.current;
      if (current.includes(seatId)) {
        setSelectedSeatIds(current.filter((id) => id !== seatId));
        return;
      }
      if (current.length >= MAX_SEATS_PER_HOLD) {
        showToast('error', `You can select at most ${MAX_SEATS_PER_HOLD} seats`);
        return;
      }
      setSelectedSeatIds([...current, seatId]);
    },
    [showToast]
  );

  const handleClearSelection = useCallback(() => {
    setSelectedSeatIds([]);
    setSuggestedSeatIds(null);
  }, []);

  const handleApiError = useCallback(
    async (err) => {
      if (!(err instanceof ApiRequestError)) {
        showToast('error', err?.message || 'Unexpected error');
        return;
      }

      if (err.kind === 'network') {
        showToast('error', err.message);
        return;
      }

      switch (err.code) {
        case 'SEAT_TAKEN': {
          const takenIds = Array.isArray(err.details?.unavailableSeatIds)
            ? new Set(err.details.unavailableSeatIds)
            : null;
          if (takenIds) {
            setSelectedSeatIds((prev) => prev.filter((id) => !takenIds.has(id)));
          }
          setSuggestedSeatIds(null);
          showToast(
            'error',
            'Sorry, someone just took one of those seats. Nothing was held, so please pick other seats.'
          );
          await refetchNow();
          break;
        }
        case 'HOLD_EXPIRED':
          showToast(
            'error',
            'Your hold expired before payment, so your seats were released and you were not charged. Please select seats again.'
          );
          await refetchNow();
          break;
        case 'PAYMENT_FAILED':
          showToast(
            'error',
            'Payment was declined. Your seats are still held, so you can try again before the timer runs out.'
          );
          break;
        case 'NOT_HOLD_OWNER':
          showToast('error', 'You do not own this hold, so you cannot pay for or release it.');
          break;
        case 'HOLD_ALREADY_PAID':
          showToast('error', 'This hold has already been paid for.');
          await refetchNow();
          break;
        case 'RATE_LIMITED':
          showToast(
            'error',
            `Rate limit reached. Please wait ${err.retryAfter || 'a few'} second(s) and try again.`
          );
          break;
        default:
          showToast('error', err.message || 'Request failed');
      }
    },
    [refetchNow, showToast]
  );

  const handleSuggestSeats = useCallback(
    async (count) => {
      if (isSuggesting || inFlight) return;
      setIsSuggesting(true);
      setBookingReceipt(null);
      try {
        const result = await suggestBestSeats(count);
        setSelectedSeatIds(result.seatIds);
        setSuggestedSeatIds(result.seatIds);
      } catch (err) {
        setSuggestedSeatIds(null);
        await handleApiError(err);
      } finally {
        setIsSuggesting(false);
      }
    },
    [isSuggesting, inFlight, handleApiError]
  );

  const handleHoldSeats = useCallback(async () => {
    if (selectedRef.current.length === 0 || inFlight) return;
    setInFlight(true);
    try {
      await holdSeats(activeUser, selectedRef.current);
      setSelectedSeatIds([]);
      setSuggestedSeatIds(null);
      setBookingReceipt(null);
      await refetchNow();
    } catch (err) {
      await handleApiError(err);
    } finally {
      setInFlight(false);
    }
  }, [activeUser, inFlight, refetchNow, handleApiError]);

  const handlePayHold = useCallback(
    async (holdId, simulateFail) => {
      if (!holdId || inFlight) return;
      setInFlight(true);
      try {
        const receipt = await payHold(activeUser, holdId, simulateFail);
        setBookingReceipt(receipt);
        await refetchNow();
        loadBookings(activeUser);
      } catch (err) {
        await handleApiError(err);
      } finally {
        setInFlight(false);
      }
    },
    [activeUser, inFlight, refetchNow, loadBookings, handleApiError]
  );

  const handleReleaseHold = useCallback(
    async (holdId) => {
      if (!holdId || inFlight) return;
      setInFlight(true);
      try {
        await releaseHold(activeUser, holdId);
        showToast('info', 'Hold released. Seats are available again.');
        await refetchNow();
      } catch (err) {
        await handleApiError(err);
      } finally {
        setInFlight(false);
      }
    },
    [activeUser, inFlight, refetchNow, handleApiError, showToast]
  );

  const handleHoldExpired = useCallback(() => {
    showToast(
      'error',
      'Your hold expired before payment, so your seats were released and you were not charged. Please select seats again.'
    );
    refetchNow();
  }, [refetchNow, showToast]);

  const handleResetReceipt = useCallback(() => {
    setBookingReceipt(null);
  }, []);

  const handleResetAllSeats = useCallback(async () => {
    if (inFlight) return;
    setInFlight(true);
    try {
      const data = await resetAllSeatsApi();
      clearAllPendingKeys();
      setSelectedSeatIds([]);
      setSuggestedSeatIds(null);
      setBookingReceipt(null);
      setMyBookings([]);
      setBookingsError(null);
      await refetchNow();
      showToast('info', `All ${data.seats} seats reset to unsold (AVAILABLE).`);
    } catch (err) {
      await handleApiError(err);
    } finally {
      setInFlight(false);
    }
  }, [inFlight, refetchNow, handleApiError, showToast]);

  return (
    <div className="app">
      <header className="header">
        <div className="header__brand">
          <h1 className="header__title">Concert Seat Booking</h1>
          <span
            className={`status-pill ${isLive ? 'status-pill--live' : 'status-pill--offline'}`}
          >
            <span className="status-pill__dot" aria-hidden="true" />
            {isLive ? 'Live' : 'Reconnecting...'}
          </span>
        </div>

        <nav className="nav-tabs" aria-label="Primary views">
          <button
            type="button"
            className={`nav-tabs__btn ${activeTab === 'book' ? 'nav-tabs__btn--active' : ''}`}
            onClick={() => setActiveTab('book')}
          >
            Book seats
          </button>
          <button
            type="button"
            className={`nav-tabs__btn ${activeTab === 'tickets' ? 'nav-tabs__btn--active' : ''}`}
            onClick={() => setActiveTab('tickets')}
          >
            My tickets ({myBookings.length})
          </button>
        </nav>

        <div className="header__user">
          <span className="active-user-label">
            Active user: <strong>{activeUser}</strong>
          </span>
          <UserPicker
            activeUser={activeUser}
            onSelectUser={handleSelectUser}
            disabled={inFlight}
          />
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            disabled={inFlight}
            onClick={handleResetAllSeats}
            title="Clear all holds and bookings so every seat is unsold"
          >
            Reset all seats
          </button>
        </div>
      </header>

      <Toast key={toast?.id ?? 'none'} toast={toast} onDismiss={dismissToast} />

      {activeTab === 'book' ? (
        <main className="layout">
          <SeatGrid
            seats={seats}
            selectedSet={selectedSet}
            mySoldSeatSet={mySoldSeatSet}
            maxSeats={MAX_SEATS_PER_HOLD}
            isLoading={isLoading}
            isSuggesting={isSuggesting}
            suggestionNote={suggestionNote}
            onToggleSeat={handleToggleSeat}
            onSuggestSeats={handleSuggestSeats}
          />

          <BookingPanel
            selectedSeats={selectedSeats}
            soldSeats={soldSeats}
            myBookings={myBookings}
            maxSeats={MAX_SEATS_PER_HOLD}
            activeHold={activeHold}
            clockOffset={clockOffset}
            bookingReceipt={bookingReceipt}
            inFlight={inFlight}
            onClearSelection={handleClearSelection}
            onHoldSeats={handleHoldSeats}
            onPayHold={handlePayHold}
            onReleaseHold={handleReleaseHold}
            onHoldExpired={handleHoldExpired}
            onResetReceipt={handleResetReceipt}
            onOpenTickets={() => setActiveTab('tickets')}
          />
        </main>
      ) : (
        <main>
          <MyTickets
            bookings={myBookings}
            isLoading={isLoadingBookings}
            error={bookingsError}
            activeUser={activeUser}
            onRefresh={() => loadBookings(activeUser)}
            onBackToSeats={() => setActiveTab('book')}
          />
        </main>
      )}

      <LiveStats refreshTrigger={seats} />
    </div>
  );
}
