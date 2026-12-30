import { useState } from 'react';
import { useCountdown } from '../hooks/useCountdown.js';
import { summarizeByTier } from '../tiers.js';

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
});

function formatPaise(paise) {
  return inrFormatter.format(paise / 100);
}

function TierBreakdown({ seats }) {
  const tiers = summarizeByTier(seats);
  if (tiers.length === 0) return null;

  return (
    <div className="tier-breakdown">
      {tiers.map((tier) => (
        <div key={`${tier.key}-${tier.unitPricePaise}`} className="tier-breakdown__row">
          <span>
            {tier.count} × {tier.label} ({formatPaise(tier.unitPricePaise)})
          </span>
          <span>{formatPaise(tier.subtotalPaise)}</span>
        </div>
      ))}
    </div>
  );
}

function SoldAndBoughtSummary({ soldSeats, myBookings, onOpenTickets }) {
  const myBoughtSeatIds = myBookings.flatMap((b) => b.seatIds);

  return (
    <div className="panel panel--secondary" aria-label="Sold seats and your tickets">
      <div className="panel__header">
        <h3 className="panel__subtitle">Sold &amp; bought seats</h3>
        <span className="panel__count">{soldSeats.length} sold</span>
      </div>

      <dl className="summary-list">
        <div className="summary-list__row">
          <dt>Your bought tickets</dt>
          <dd>
            {myBoughtSeatIds.length > 0 ? myBoughtSeatIds.join(', ') : 'None yet'}
          </dd>
        </div>
        <div className="summary-list__row">
          <dt>All sold seats</dt>
          <dd>
            {soldSeats.length > 0 ? soldSeats.map((s) => s.id).join(', ') : 'None'}
          </dd>
        </div>
      </dl>

      {myBookings.length > 0 ? (
        <button
          type="button"
          className="btn btn--secondary btn--full btn--sm"
          onClick={onOpenTickets}
        >
          View my tickets ({myBookings.length})
        </button>
      ) : null}
    </div>
  );
}

export default function BookingPanel({
  guest,
  selectedSeats,
  soldSeats,
  myBookings,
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

  // Mode 3: Success receipt after payment
  if (bookingReceipt) {
    mainCard = (
      <div className="panel" aria-label="Booking summary">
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
        <div className="panel__actions">
          <button
            type="button"
            className="btn btn--primary"
            onClick={onOpenTickets}
          >
            View my tickets
          </button>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={onResetReceipt}
          >
            Book more seats
          </button>
        </div>
      </div>
    );
  } else if (activeHold) {
    // Mode 2: Holding (derived from seats with mine: true)
    mainCard = (
      <div className="panel" aria-label="Active hold">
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
        </dl>

        <TierBreakdown seats={activeHold.seats} />

        <dl className="summary-list">
          <div className="summary-list__row summary-list__row--total">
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
      </div>
    );
  } else {
    // Mode 1: Selecting seats
    const totalPaise = selectedSeats.reduce((sum, s) => sum + s.pricePaise, 0);

    mainCard = (
      <div className="panel" aria-label="Seat selection">
        <div className="panel__header">
          <h2 className="panel__title">Your selection</h2>
          <span className="panel__count">
            {selectedSeats.length}/{maxSeats}
          </span>
        </div>

        {selectedSeats.length === 0 ? (
          <p className="panel__empty">Click any green seat to select up to {maxSeats} seats.</p>
        ) : (
          <>
            <dl className="summary-list">
              <div className="summary-list__row">
                <dt>Seats</dt>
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
            className="btn btn--primary"
            disabled={selectedSeats.length === 0 || inFlight}
            onClick={onHoldSeats}
          >
            {guest ? 'Log in to hold seats' : inFlight ? 'Holding...' : 'Hold seats'}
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
      </div>
    );
  }

  return (
    <aside className="sidebar">
      {mainCard}
      <SoldAndBoughtSummary
        soldSeats={soldSeats}
        myBookings={myBookings}
        onOpenTickets={onOpenTickets}
      />
    </aside>
  );
}
