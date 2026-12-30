import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiRequestError,
  fetchConcert,
  holdSeats,
  payHold,
  releaseHold,
  suggestBestSeats,
} from '../api.js';
import { useSeats } from '../hooks/useSeats.js';
import {
  formatPriceRange,
  formatShowDateTime,
  formatUtcTimestamp,
} from '../format.js';
import SeatGrid from './SeatGrid.jsx';
import BookingPanel from './BookingPanel.jsx';
import LiveStats from './LiveStats.jsx';
import { Badge, EmptyState } from './ui.jsx';

const MAX_SEATS_PER_HOLD = 6;

const SHOW_STATUS_LABELS = {
  ON_SALE: { text: 'On sale', tone: 'success' },
  SOLD_OUT: { text: 'Sold out', tone: 'danger' },
  CANCELLED: { text: 'Cancelled', tone: 'danger' },
  UPCOMING: { text: 'Opens soon', tone: 'warning' },
  CLOSED: { text: 'Closed', tone: 'neutral' },
};

export default function ConcertDetailPage({
  session,
  slug,
  requestedShowId,
  initialSelection,
  myBookings,
  onReloadBookings,
  onBackToConcerts,
  onRequireLogin,
  onOpenTickets,
  onSelectShowUrl,
  onLiveChange,
  showToast,
}) {
  const user = session.user;
  const [concert, setConcert] = useState(null);
  const [isLoadingConcert, setIsLoadingConcert] = useState(true);
  const [concertError, setConcertError] = useState(null);
  const [selectedShowId, setSelectedShowId] = useState(requestedShowId || null);

  const [selectedSeatIds, setSelectedSeatIds] = useState([]);
  const [suggestedSeatIds, setSuggestedSeatIds] = useState(null);
  const [isSuggesting, setIsSuggesting] = useState(false);
  const [bookingReceipt, setBookingReceipt] = useState(null);
  const [inFlight, setInFlight] = useState(false);

  const restoredRef = useRef(false);

  const loadConcert = useCallback(async (signal) => {
    setIsLoadingConcert(true);
    try {
      const data = await fetchConcert(slug, signal);
      setConcert(data.concert);
      setConcertError(null);
      const shows = data.concert?.shows || [];
      setSelectedShowId((prev) => {
        if (prev && shows.some((s) => s.id === prev)) return prev;
        if (requestedShowId && shows.some((s) => s.id === requestedShowId)) return requestedShowId;
        const bookable = shows.find((s) => s.bookable);
        return bookable?.id || shows[0]?.id || null;
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      setConcert(null);
      setConcertError(err?.message || 'Unable to load concert details.');
    } finally {
      setIsLoadingConcert(false);
    }
  }, [slug, requestedShowId]);

  useEffect(() => {
    const controller = new AbortController();
    loadConcert(controller.signal);
    return () => controller.abort();
  }, [loadConcert]);

  useEffect(() => {
    if (
      !restoredRef.current &&
      selectedShowId &&
      initialSelection?.showId === selectedShowId &&
      Array.isArray(initialSelection.seatIds) &&
      initialSelection.seatIds.length > 0
    ) {
      restoredRef.current = true;
      setSelectedSeatIds(initialSelection.seatIds);
    }
  }, [selectedShowId, initialSelection]);

  const {
    show: liveShow,
    seats,
    clockOffset,
    isLive,
    isLoading: isLoadingSeats,
    error: seatsError,
    refetchNow,
  } = useSeats(selectedShowId);

  useEffect(() => {
    onLiveChange?.(isLive);
  }, [isLive, onLiveChange]);

  const selectedRef = useRef(selectedSeatIds);
  selectedRef.current = selectedSeatIds;

  const currentShowMeta = useMemo(() => {
    return concert?.shows?.find((s) => s.id === selectedShowId) || null;
  }, [concert, selectedShowId]);

  const bookingDisabled = liveShow ? !liveShow.bookable : currentShowMeta ? !currentShowMeta.bookable : true;
  const bookingReason = liveShow?.bookingReason ?? currentShowMeta?.bookingReason ?? 'UNAVAILABLE';

  const activeHold = useMemo(() => {
    const mySeats = seats.filter((s) => s.mine);
    if (mySeats.length === 0) return null;
    return {
      holdId: mySeats[0].holdId,
      expiresAt: mySeats[0].expiresAt,
      seats: mySeats,
      totalPaise: mySeats.reduce((sum, s) => sum + s.pricePaise, 0),
    };
  }, [seats]);

  const currentStep = bookingReceipt ? 4 : activeHold ? 3 : selectedSeatIds.length > 0 ? 2 : 1;

  const selectedSet = useMemo(() => new Set(selectedSeatIds), [selectedSeatIds]);

  const myShowBookings = useMemo(() => {
    return myBookings.filter((b) => b.showId === selectedShowId);
  }, [myBookings, selectedShowId]);

  const mySoldSeatSet = useMemo(() => {
    const set = new Set();
    for (const booking of myShowBookings) {
      for (const id of booking.seatIds || []) {
        set.add(id);
      }
    }
    return set;
  }, [myShowBookings]);

  const soldSeats = useMemo(() => seats.filter((s) => s.status === 'SOLD'), [seats]);

  const selectedSeats = useMemo(() => {
    if (selectedSeatIds.length === 0) return [];
    const seatMap = new Map(seats.map((s) => [s.id, s]));
    return selectedSeatIds.map((id) => seatMap.get(id)).filter(Boolean);
  }, [seats, selectedSeatIds]);

  const suggestionNote = useMemo(() => {
    if (!suggestedSeatIds || suggestedSeatIds.length === 0) return null;
    if (
      selectedSeatIds.length !== suggestedSeatIds.length ||
      !suggestedSeatIds.every((id) => selectedSet.has(id))
    ) {
      return null;
    }
    return `Suggested best ${suggestedSeatIds.length} adjacent seat(s): ${suggestedSeatIds.join(', ')}.`;
  }, [suggestedSeatIds, selectedSeatIds.length, selectedSet]);

  useEffect(() => {
    if (selectedRef.current.length === 0 || seats.length === 0) return;
    const statusById = new Map(seats.map((s) => [s.id, s.status]));
    const removed = [];
    const kept = [];

    for (const id of selectedRef.current) {
      if (statusById.get(id) === 'AVAILABLE') kept.push(id);
      else removed.push(id);
    }

    if (removed.length > 0) {
      setSelectedSeatIds(kept);
      setSuggestedSeatIds(null);
      showToast('error', `Seat(s) ${removed.join(', ')} are no longer available and were removed from your selection.`);
    }
  }, [seats, showToast]);

  const handleSelectShow = (showId) => {
    if (showId === selectedShowId) return;
    setSelectedShowId(showId);
    setSelectedSeatIds([]);
    setSuggestedSeatIds(null);
    setBookingReceipt(null);
    onSelectShowUrl?.(slug, showId);
  };

  const handleToggleSeat = useCallback((seatId) => {
    setBookingReceipt(null);
    setSuggestedSeatIds(null);
    const current = selectedRef.current;
    if (current.includes(seatId)) {
      setSelectedSeatIds(current.filter((id) => id !== seatId));
      return;
    }
    if (current.length >= MAX_SEATS_PER_HOLD) {
      showToast('error', `You can select at most ${MAX_SEATS_PER_HOLD} seats.`);
      return;
    }
    setSelectedSeatIds([...current, seatId]);
  }, [showToast]);

  const handleClearSelection = useCallback(() => {
    setSelectedSeatIds([]);
    setSuggestedSeatIds(null);
  }, []);

  const handleApiError = useCallback(async (err) => {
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
        showToast('error', 'Someone just took one of those seats. Nothing was held.');
        await refetchNow();
        break;
      }
      case 'ACTIVE_HOLD_EXISTS':
        showToast('error', err.message);
        await refetchNow();
        break;
      case 'SHOW_UNAVAILABLE':
        showToast('error', err.message || 'This show is no longer available for booking.');
        await refetchNow();
        loadConcert();
        break;
      case 'HOLD_EXPIRED':
        showToast('error', 'Your hold expired before payment, so your seats were released and you were not charged.');
        await refetchNow();
        break;
      case 'PAYMENT_FAILED':
        showToast('error', 'Simulated payment was declined. Your seats remain held until the timer runs out, so you can retry.');
        break;
      case 'NOT_HOLD_OWNER':
        showToast('error', 'You do not own this hold.');
        break;
      case 'HOLD_ALREADY_PAID':
        showToast('error', 'This hold has already been paid for.');
        await refetchNow();
        break;
      case 'RATE_LIMITED':
        showToast('error', `Rate limit reached. Please wait ${err.retryAfter || 'a few'} second(s) and try again.`);
        break;
      default:
        showToast('error', err.message || 'Request failed');
    }
  }, [refetchNow, loadConcert, showToast]);

  const handleSuggestSeats = useCallback(async (count) => {
    if (!selectedShowId || isSuggesting || inFlight) return;
    setIsSuggesting(true);
    setBookingReceipt(null);
    try {
      const result = await suggestBestSeats(selectedShowId, count);
      setSelectedSeatIds(result.seatIds);
      setSuggestedSeatIds(result.seatIds);
    } catch (err) {
      setSuggestedSeatIds(null);
      await handleApiError(err);
    } finally {
      setIsSuggesting(false);
    }
  }, [selectedShowId, isSuggesting, inFlight, handleApiError]);

  const handleHoldSeats = useCallback(async () => {
    if (!selectedShowId || selectedRef.current.length === 0 || inFlight) return;
    if (!user) {
      onRequireLogin({
        returnTo: `/concerts/${slug}?show=${encodeURIComponent(selectedShowId)}`,
        showId: selectedShowId,
        seatIds: selectedRef.current,
      });
      return;
    }
    setInFlight(true);
    try {
      await holdSeats(session, selectedShowId, selectedRef.current);
      setSelectedSeatIds([]);
      setSuggestedSeatIds(null);
      setBookingReceipt(null);
      await refetchNow();
      loadConcert();
    } catch (err) {
      await handleApiError(err);
    } finally {
      setInFlight(false);
    }
  }, [selectedShowId, inFlight, user, onRequireLogin, slug, session, refetchNow, loadConcert, handleApiError]);

  const handlePayHold = useCallback(async (holdId, simulateFail) => {
    if (!holdId || inFlight) return;
    setInFlight(true);
    try {
      const receipt = await payHold(session, holdId, simulateFail);
      setBookingReceipt(receipt);
      await refetchNow();
      await onReloadBookings();
      loadConcert();
    } catch (err) {
      await handleApiError(err);
    } finally {
      setInFlight(false);
    }
  }, [session, inFlight, refetchNow, onReloadBookings, loadConcert, handleApiError]);

  const handleReleaseHold = useCallback(async (holdId) => {
    if (!holdId || inFlight) return;
    setInFlight(true);
    try {
      await releaseHold(session, holdId);
      showToast('info', 'Hold released. Seats are available again.');
      await refetchNow();
      loadConcert();
    } catch (err) {
      await handleApiError(err);
    } finally {
      setInFlight(false);
    }
  }, [session, inFlight, refetchNow, loadConcert, handleApiError, showToast]);

  const handleHoldExpired = useCallback(() => {
    showToast('error', 'Your hold expired before payment, so your seats were released and you were not charged.');
    refetchNow();
  }, [refetchNow, showToast]);

  if (isLoadingConcert && !concert) {
    return (
      <div className="panel" style={{ padding: 28 }}>
        <div className="skeleton skeleton-line skeleton-line--short" style={{ marginBottom: 14 }} />
        <div className="skeleton skeleton-line skeleton-line--title" style={{ marginBottom: 10 }} />
        <div className="skeleton skeleton-line skeleton-line--mid" />
      </div>
    );
  }

  if (concertError || !concert) {
    return (
      <EmptyState
        title="Concert unavailable"
        message={concertError || 'We could not find this concert.'}
        actionLabel="Back to events"
        onAction={onBackToConcerts}
      />
    );
  }

  const steps = [
    [1, 'Show'],
    [2, 'Seats'],
    [3, 'Checkout'],
    [4, 'Confirmed'],
  ];

  return (
    <div>
      <div className="detail-top no-print">
        <button type="button" className="link-btn" onClick={onBackToConcerts}>
          ← Back to events
        </button>
        <div className="stepper" aria-label="Booking progress">
          {steps.map(([num, label]) => (
            <span
              key={num}
              className={`stepper__step ${
                currentStep === num
                  ? 'stepper__step--active'
                  : currentStep > num
                    ? 'stepper__step--done'
                    : ''
              }`}
            >
              {num}. {label}
            </span>
          ))}
        </div>
      </div>

      <section className="event-banner">
        <div className="event-banner__media">
          <img src={concert.posterUrl} alt={`${concert.title} poster`} width="960" height="540" />
        </div>
        <div className="event-banner__body">
          <div className="concert-card__badges">
            <Badge tone="neutral">{concert.genre}</Badge>
            {concert.status === 'CANCELLED' ? (
              <Badge tone="danger">Cancelled</Badge>
            ) : (
              <Badge tone="success">On sale</Badge>
            )}
          </div>
          <h1 className="event-banner__title">{concert.title}</h1>
          <p className="event-banner__artist">{concert.artist}</p>
          <p className="event-banner__desc">{concert.description}</p>
          <dl className="event-banner__stats">
            <div>
              <dt>Price range</dt>
              <dd>{formatPriceRange(concert.priceRangePaise)}</dd>
            </div>
            <div>
              <dt>Shows</dt>
              <dd>{concert.shows.length}</dd>
            </div>
          </dl>
        </div>
      </section>

      <section className="shows-section" aria-label="Select a show">
        <div className="section-header" style={{ marginBottom: 12 }}>
          <h2 className="section-heading" style={{ fontSize: '1.35rem' }}>Select show</h2>
        </div>

        {concert.shows.length === 0 ? (
          <p className="muted">No active shows are scheduled for this concert.</p>
        ) : (
          <div className="shows-grid">
            {concert.shows.map((show) => {
              const statusMeta = SHOW_STATUS_LABELS[show.displayStatus] || SHOW_STATUS_LABELS.CLOSED;
              const isActive = show.id === selectedShowId;
              const pct = show.availability.total > 0
                ? Math.round((show.availability.available / show.availability.total) * 100)
                : 0;
              return (
                <button
                  key={show.id}
                  type="button"
                  className={`show-card ${isActive ? 'show-card--active' : ''}`}
                  aria-pressed={isActive}
                  onClick={() => handleSelectShow(show.id)}
                >
                  <div className="show-card__top">
                    <strong>{show.label || 'Live Show'}</strong>
                    <Badge tone={statusMeta.tone}>{statusMeta.text}</Badge>
                  </div>
                  <div className="show-card__date">{formatShowDateTime(show.startsAt)}</div>
                  <div className="show-card__sub">{formatUtcTimestamp(show.startsAt)}</div>
                  <div className="show-card__venue">{show.venue.name}, {show.venue.city}</div>
                  <div className="show-card__sub">{show.venue.address}</div>
                  <div className="availability-bar" aria-hidden="true">
                    <div className="availability-bar__fill" style={{ width: `${pct}%` }} />
                  </div>
                  <div className="show-card__bottom">
                    <span>{formatPriceRange(show.priceRangePaise)}</span>
                    <span className="muted">
                      {show.availability.available} / {show.availability.total} left
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {seatsError ? (
        <div className="banner banner--error" role="alert">
          <span>{seatsError}</span>
          <button type="button" className="btn btn--secondary btn--sm" onClick={refetchNow}>Retry</button>
        </div>
      ) : null}

      {selectedShowId ? (
        <>
          <div className="booking-layout">
            <SeatGrid
              seats={seats}
              selectedSet={selectedSet}
              mySoldSeatSet={mySoldSeatSet}
              maxSeats={MAX_SEATS_PER_HOLD}
              isLoading={isLoadingSeats}
              isSuggesting={isSuggesting}
              bookingDisabled={bookingDisabled && !activeHold}
              suggestionNote={suggestionNote}
              onToggleSeat={handleToggleSeat}
              onSuggestSeats={handleSuggestSeats}
            />

            <BookingPanel
              guest={!user}
              showInfo={liveShow || currentShowMeta}
              bookingDisabled={bookingDisabled}
              bookingReason={bookingReason}
              selectedSeats={selectedSeats}
              soldSeats={soldSeats}
              myShowBookings={myShowBookings}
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
              onResetReceipt={() => setBookingReceipt(null)}
              onOpenTickets={onOpenTickets}
            />
          </div>

          <LiveStats
            showId={selectedShowId}
            refreshTrigger={seats}
            admin={user?.role === 'admin'}
          />
        </>
      ) : null}
    </div>
  );
}
