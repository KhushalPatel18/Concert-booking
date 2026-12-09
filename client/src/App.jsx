import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiRequestError, holdSeats, payHold, releaseHold } from './api.js';
import { clearPendingKeysForUser } from './idempotency.js';
import { useSeats } from './hooks/useSeats.js';
import UserPicker from './components/UserPicker.jsx';
import SeatGrid from './components/SeatGrid.jsx';
import BookingPanel from './components/BookingPanel.jsx';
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
  const [selectedSeatIds, setSelectedSeatIds] = useState([]);
  const [bookingReceipt, setBookingReceipt] = useState(null);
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

  const selectedSeats = useMemo(() => {
    if (selectedSeatIds.length === 0) return [];
    const seatMap = new Map(seats.map((s) => [s.id, s]));
    return selectedSeatIds.map((id) => seatMap.get(id)).filter(Boolean);
  }, [seats, selectedSeatIds]);

  // If a locally selected seat becomes unavailable on a poll, prune it and notify the user.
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
      setBookingReceipt(null);
      setToast(null);
    },
    [activeUser]
  );

  // Kept stable with a ref so React.memo on Seat avoids re-rendering 500 buttons on polls.
  const handleToggleSeat = useCallback(
    (seatId) => {
      setBookingReceipt(null);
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
        default:
          showToast('error', err.message || 'Request failed');
      }
    },
    [refetchNow, showToast]
  );

  const handleHoldSeats = useCallback(async () => {
    if (selectedRef.current.length === 0 || inFlight) return;
    setInFlight(true);
    try {
      await holdSeats(activeUser, selectedRef.current);
      setSelectedSeatIds([]);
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
      } catch (err) {
        await handleApiError(err);
      } finally {
        setInFlight(false);
      }
    },
    [activeUser, inFlight, refetchNow, handleApiError]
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

        <div className="header__user">
          <span className="active-user-label">
            Active user: <strong>{activeUser}</strong>
          </span>
          <UserPicker
            activeUser={activeUser}
            onSelectUser={handleSelectUser}
            disabled={inFlight}
          />
        </div>
      </header>

      <Toast key={toast?.id ?? 'none'} toast={toast} onDismiss={dismissToast} />

      <main className="layout">
        <SeatGrid
          seats={seats}
          selectedSet={selectedSet}
          isLoading={isLoading}
          onToggleSeat={handleToggleSeat}
        />

        <BookingPanel
          selectedSeats={selectedSeats}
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
        />
      </main>
    </div>
  );
}
