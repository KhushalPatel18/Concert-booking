import { useState } from 'react';
import { useCountdown } from '../hooks/useCountdown.js';

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
});

function formatPaise(paise) {
  return inrFormatter.format(paise / 100);
}

export default function BookingPanel({
  selectedSeats,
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
}) {
  const [simulateFail, setSimulateFail] = useState(false);

  const countdown = useCountdown(
    activeHold?.holdId ?? null,
    activeHold?.expiresAt ?? null,
    clockOffset,
    onHoldExpired
  );

  // Mode 3: Success receipt after payment
  if (bookingReceipt) {
    return (
      <aside className="panel" aria-label="Booking summary">
        <div className="panel__badge panel__badge--success">Booked!</div>
        <h2 className="panel__title">Tickets confirmed</h2>
        <dl className="summary-list">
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
        </dl>
        <button
          type="button"
          className="btn btn--primary btn--full"
          onClick={onResetReceipt}
        >
          Book more seats
        </button>
      </aside>
    );
  }

  // Mode 2: Holding (derived from seats with mine: true)
  if (activeHold) {
    return (
      <aside className="panel" aria-label="Active hold">
        <div className="panel__header">
          <h2 className="panel__title">Active hold</h2>
          <span
            className={`countdown ${countdown.isUrgent ? 'countdown--urgent' : ''} ${
              countdown.isExpired ? 'countdown--expired' : ''
            }`}
            aria-live="polite"
          >
            {countdown.formatted}
          </span>
        </div>

        {countdown.isExpired ? (
          <p className="panel__expired-note" role="status">
            Hold timer reached 00:00. Refreshing seat availability...
          </p>
        ) : null}

        <dl className="summary-list">
          <div className="summary-list__row">
            <dt>Seats ({activeHold.seats.length})</dt>
            <dd>{activeHold.seats.map((s) => s.id).join(', ')}</dd>
          </div>
          <div className="summary-list__row">
            <dt>Total</dt>
            <dd>{formatPaise(activeHold.totalPaise)}</dd>
          </div>
        </dl>

        {!countdown.isExpired ? (
          <>
            <label className="checkbox-row">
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
                className="btn btn--primary"
                disabled={inFlight}
                onClick={() => onPayHold(activeHold.holdId, simulateFail)}
              >
                {inFlight ? 'Processing...' : 'Pay now'}
              </button>
              <button
                type="button"
                className="btn btn--secondary"
                disabled={inFlight}
                onClick={() => onReleaseHold(activeHold.holdId)}
              >
                Release seats
              </button>
            </div>
          </>
        ) : (
          <div className="panel__actions">
            <button
              type="button"
              className="btn btn--secondary btn--full"
              disabled={inFlight}
              onClick={() => onReleaseHold(activeHold.holdId)}
            >
              Clear hold
            </button>
          </div>
        )}
      </aside>
    );
  }

  // Mode 1: Selecting seats
  const totalPaise = selectedSeats.reduce((sum, s) => sum + s.pricePaise, 0);

  return (
    <aside className="panel" aria-label="Seat selection">
      <div className="panel__header">
        <h2 className="panel__title">Your selection</h2>
        <span className="panel__count">
          {selectedSeats.length}/{maxSeats}
        </span>
      </div>

      {selectedSeats.length === 0 ? (
        <p className="panel__empty">Click any green seat to select up to {maxSeats} seats.</p>
      ) : (
        <dl className="summary-list">
          <div className="summary-list__row">
            <dt>Seats</dt>
            <dd>{selectedSeats.map((s) => s.id).join(', ')}</dd>
          </div>
          <div className="summary-list__row">
            <dt>Total</dt>
            <dd>{formatPaise(totalPaise)}</dd>
          </div>
        </dl>
      )}

      <div className="panel__actions">
        <button
          type="button"
          className="btn btn--primary"
          disabled={selectedSeats.length === 0 || inFlight}
          onClick={onHoldSeats}
        >
          {inFlight ? 'Holding...' : 'Hold seats'}
        </button>
        {selectedSeats.length > 0 ? (
          <button
            type="button"
            className="btn btn--ghost"
            disabled={inFlight}
            onClick={onClearSelection}
          >
            Clear
          </button>
        ) : null}
      </div>
    </aside>
  );
}
