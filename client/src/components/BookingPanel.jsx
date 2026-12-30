import { useState } from 'react';
import { useCountdown } from '../hooks/useCountdown.js';
import { summarizeByTier } from '../tiers.js';
import { BOOKING_REASON_LABELS, formatPaise, formatShowDateTime } from '../format.js';

function TierBreakdown({ seats }) {
  const tiers = summarizeByTier(seats);
  if (tiers.length === 0) return null;

  return (
    <div className="tier-breakdown">
      {tiers.map((tier) => (
        <div key={`${tier.key}-${tier.label}-${tier.unitPricePaise}`} className="tier-breakdown__row">
          <span>
            {tier.count} × {tier.label} ({formatPaise(tier.unitPricePaise)})
          </span>
          <span>{formatPaise(tier.subtotalPaise)}</span>
        </div>
      ))}
    </div>
  );
}

function ShowStatusCard({ soldSeats, myShowBookings, onOpenTickets }) {
  const myBoughtSeatIds = myShowBookings.flatMap((b) => b.seatIds);

  return (
    <div className="panel" aria-label="Show ticket summary">
      <div className="panel__header" style={{ marginBottom: 10 }}>
        <h3 className="panel__subtitle">This show</h3>
        <span className="panel__count">{soldSeats.length} sold</span>
      </div>

      <dl className="summary-list" style={{ marginBottom: myShowBookings.length > 0 ? 12 : 0 }}>
        <div className="summary-list__row">
          <dt>Your seats</dt>
          <dd>{myBoughtSeatIds.length > 0 ? myBoughtSeatIds.join(', ') : 'None yet'}</dd>
        </div>
      </dl>

      {myShowBookings.length > 0 ? (
        <button
          type="button"
          className="btn btn--secondary btn--full btn--sm"
          onClick={onOpenTickets}
        >
          View my tickets ({myShowBookings.length})
        </button>
      ) : null}
    </div>
  );
}

export default function BookingPanel({
  guest,
  showInfo,
  bookingDisabled,
  bookingReason,
  selectedSeats,
  soldSeats,
  myShowBookings,
  maxSeats,
  activeHold,
  clockOffset,
  bookingReceipt,
  inFlight,
  onClearSelection,
  onHoldSeats,
  onPayHold,
  onReleaseHold,
  onHoldExpired,
  onResetReceipt,
  onOpenTickets,
}) {
  const [simulateFail, setSimulateFail] = useState(false);

  const countdown = useCountdown(
    activeHold?.holdId ?? null,
    activeHold?.expiresAt ?? null,
    clockOffset,
    onHoldExpired
  );

  let mainCard;

  if (bookingReceipt) {
    mainCard = (
      <div className="panel" aria-label="Booking confirmation">
        <div className="confirm-icon" aria-hidden="true">✓</div>
        <h2 className="panel__title" style={{ marginBottom: 6 }}>Booking confirmed</h2>
        <p className="panel__note">
          Simulated checkout completed. No real payment was charged.
        </p>
        <dl className="summary-list">
          {bookingReceipt.bookingReference ? (
            <div className="summary-list__row">
              <dt>Booking ref</dt>
              <dd className="mono">{bookingReceipt.bookingReference}</dd>
            </div>
          ) : null}
          <div className="summary-list__row">
            <dt>Seats</dt>
            <dd>{bookingReceipt.seatIds.join(', ')}</dd>
          </div>
          <div className="summary-list__row">
            <dt>Total paid</dt>
            <dd>{formatPaise(bookingReceipt.totalPaise)}</dd>
          </div>
          <div className="summary-list__row">
            <dt>Payment ref</dt>
            <dd className="mono">{bookingReceipt.paymentReference}</dd>
          </div>
          {Array.isArray(bookingReceipt.ticketCodes) && bookingReceipt.ticketCodes.length > 0 ? (
            <div className="summary-list__row">
              <dt>Ticket code(s)</dt>
              <dd className="mono">{bookingReceipt.ticketCodes.join(', ')}</dd>
            </div>
          ) : null}
        </dl>
        <div className="panel__actions">
          <button type="button" className="btn btn--primary btn--full" onClick={onOpenTickets}>
            View my tickets
          </button>
          <button type="button" className="btn btn--secondary btn--full btn--sm" onClick={onResetReceipt}>
            Select more seats
          </button>
        </div>
      </div>
    );
  } else if (activeHold) {
    mainCard = (
      <div className="panel" aria-label="Checkout summary">
        <div className="panel__header">
          <h2 className="panel__title">Checkout</h2>
          <span
            className={`countdown ${countdown.isUrgent ? 'countdown--urgent' : ''} ${
              countdown.isExpired ? 'countdown--expired' : ''
            }`}
            aria-live="polite"
          >
            {countdown.formatted}
          </span>
        </div>

        {showInfo ? (
          <p className="panel__note">
            <strong style={{ color: 'var(--text)' }}>{showInfo.eventTitle || showInfo.label}</strong>
            <br />
            {formatShowDateTime(showInfo.startsAt)}
          </p>
        ) : null}

        {countdown.isExpired ? (
          <p className="panel__expired-note" role="status">
            Your hold reached 00:00. Refreshing seat availability…
          </p>
        ) : null}

        <dl className="summary-list">
          <div className="summary-list__row">
            <dt>Held seats ({activeHold.seats.length})</dt>
            <dd>{activeHold.seats.map((s) => s.id).join(', ')}</dd>
          </div>
        </dl>

        <TierBreakdown seats={activeHold.seats} />

        <dl className="summary-list" style={{ marginBottom: 4 }}>
          <div className="summary-list__row summary-list__row--total">
            <dt>Order total</dt>
            <dd>{formatPaise(activeHold.totalPaise)}</dd>
          </div>
        </dl>

        <div className="sim-payment-box" role="note">
          <strong>Simulated payment</strong> — demo checkout only. Do not enter real card details.
        </div>

        {!countdown.isExpired ? (
          <>
            <label className="checkbox-row" style={{ marginBottom: 14 }}>
              <input
                type="checkbox"
                checked={simulateFail}
                disabled={inFlight}
                onChange={(e) => setSimulateFail(e.target.checked)}
              />
              <span>Simulate payment failure</span>
            </label>

            <div className="panel__actions">
              <button
                type="button"
                className="btn btn--primary btn--full"
                disabled={inFlight}
                onClick={() => onPayHold(activeHold.holdId, simulateFail)}
              >
                {inFlight ? 'Processing…' : 'Pay now (simulated)'}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--full btn--sm"
                disabled={inFlight}
                onClick={() => onReleaseHold(activeHold.holdId)}
              >
                Release held seats
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="btn btn--secondary btn--full"
            disabled={inFlight}
            onClick={() => onReleaseHold(activeHold.holdId)}
          >
            Clear expired hold
          </button>
        )}
      </div>
    );
  } else {
    const totalPaise = selectedSeats.reduce((sum, s) => sum + s.pricePaise, 0);

    mainCard = (
      <div className="panel" aria-label="Order summary">
        <div className="panel__header">
          <h2 className="panel__title">Order summary</h2>
          <span className="panel__count">
            {selectedSeats.length}/{maxSeats}
          </span>
        </div>

        {bookingDisabled ? (
          <p className="panel__expired-note" role="status">
            {BOOKING_REASON_LABELS[bookingReason] || BOOKING_REASON_LABELS.UNAVAILABLE}
          </p>
        ) : selectedSeats.length === 0 ? (
          <p className="panel__empty">
            Select up to {maxSeats} available seats on the map to reserve them for checkout.
          </p>
        ) : (
          <>
            <dl className="summary-list">
              <div className="summary-list__row">
                <dt>Selected</dt>
                <dd>{selectedSeats.map((s) => s.id).join(', ')}</dd>
              </div>
            </dl>
            <TierBreakdown seats={selectedSeats} />
            <dl className="summary-list">
              <div className="summary-list__row summary-list__row--total">
                <dt>Total</dt>
                <dd>{formatPaise(totalPaise)}</dd>
              </div>
            </dl>
          </>
        )}

        <div className="panel__actions">
          <button
            type="button"
            className="btn btn--primary btn--full"
            disabled={bookingDisabled || selectedSeats.length === 0 || inFlight}
            onClick={onHoldSeats}
          >
            {bookingDisabled
              ? 'Unavailable'
              : guest
                ? 'Log in to hold seats'
                : inFlight
                  ? 'Holding seats…'
                  : 'Hold seats'}
          </button>
          {selectedSeats.length > 0 && !bookingDisabled ? (
            <button
              type="button"
              className="btn btn--ghost btn--full btn--sm"
              disabled={inFlight}
              onClick={onClearSelection}
            >
              Clear selection
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <aside className="booking-sidebar">
      {mainCard}
      <ShowStatusCard
        soldSeats={soldSeats}
        myShowBookings={myShowBookings}
        onOpenTickets={onOpenTickets}
      />
    </aside>
  );
}
