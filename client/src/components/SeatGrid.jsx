import { useMemo, useState } from 'react';
import Seat from './Seat.jsx';
import { getTierForSeat } from '../tiers.js';
import { formatPaiseWhole } from '../format.js';

export default function SeatGrid({
  seats,
  selectedSet,
  mySoldSeatSet,
  maxSeats,
  isLoading,
  isSuggesting,
  bookingDisabled,
  suggestionNote,
  onToggleSeat,
  onSuggestSeats,
}) {
  const [findCount, setFindCount] = useState(2);

  const rows = useMemo(() => {
    const grouped = new Map();
    for (const seat of seats) {
      let list = grouped.get(seat.row);
      if (!list) {
        list = [];
        grouped.set(seat.row, list);
      }
      list.push(seat);
    }
    return Array.from(grouped.entries());
  }, [seats]);

  const counts = useMemo(() => {
    let available = 0;
    let held = 0;
    let sold = 0;
    let blocked = 0;
    let soldMine = 0;
    for (const s of seats) {
      if (s.status === 'AVAILABLE') available += 1;
      else if (s.status === 'HELD') held += 1;
      else if (s.status === 'BLOCKED') blocked += 1;
      else if (s.status === 'SOLD') {
        sold += 1;
        if (mySoldSeatSet.has(s.id)) soldMine += 1;
      }
    }
    return { available, held, sold, blocked, soldMine };
  }, [seats, mySoldSeatSet]);

  // Derive tier legend directly from PostgreSQL show tier metadata & current seat prices.
  const tierLegend = useMemo(() => {
    const seen = new Map();
    for (const seat of seats) {
      const tier = getTierForSeat(seat);
      const mapKey = `${seat.tierId || tier.key}:${seat.pricePaise}`;
      if (!seen.has(mapKey)) {
        seen.set(mapKey, {
          key: tier.key,
          label: tier.label,
          pricePaise: seat.pricePaise,
        });
      }
    }
    return Array.from(seen.values()).sort((a, b) => b.pricePaise - a.pricePaise);
  }, [seats]);

  return (
    <section className="grid-section" aria-label="Seat map">
      <div className="grid-toolbar">
        <div className="legend" aria-label="Seat status legend">
          <span className="legend__item">
            <span className="legend__swatch legend__swatch--available" aria-hidden="true" />
            Available ({counts.available})
          </span>
          <span className="legend__item">
            <span className="legend__swatch legend__swatch--selected" aria-hidden="true" />
            Selected ({selectedSet.size})
          </span>
          <span className="legend__item">
            <span className="legend__swatch legend__swatch--mine" aria-hidden="true">●</span>
            Held by you
          </span>
          <span className="legend__item">
            <span className="legend__swatch legend__swatch--held-other" aria-hidden="true">H</span>
            Held by other ({counts.held})
          </span>
          <span className="legend__item">
            <span className="legend__swatch legend__swatch--sold" aria-hidden="true">×</span>
            Sold ({counts.sold})
          </span>
          <span className="legend__item">
            <span className="legend__swatch legend__swatch--sold-mine" aria-hidden="true">✓</span>
            Bought by you ({counts.soldMine})
          </span>
          {counts.blocked > 0 ? (
            <span className="legend__item">
              <span className="legend__swatch legend__swatch--blocked" aria-hidden="true">–</span>
              Unavailable ({counts.blocked})
            </span>
          ) : null}
        </div>

        <form
          className="finder"
          onSubmit={(e) => {
            e.preventDefault();
            onSuggestSeats(findCount);
          }}
        >
          <label className="finder__label" htmlFor="finder-count">
            Best
          </label>
          <select
            id="finder-count"
            className="finder__select"
            value={findCount}
            disabled={isSuggesting || bookingDisabled}
            onChange={(e) => setFindCount(Number(e.target.value))}
          >
            {Array.from({ length: maxSeats }, (_, idx) => idx + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="btn btn--secondary btn--sm"
            disabled={isSuggesting || isLoading || bookingDisabled}
          >
            {isSuggesting ? 'Finding...' : `Find best ${findCount} seats together`}
          </button>
        </form>
      </div>

      {tierLegend.length > 0 ? (
        <div className="tier-legend" aria-label="Price tiers">
          {tierLegend.map((tier) => (
            <span key={`${tier.label}-${tier.pricePaise}`} className="tier-legend__item">
              <span
                className={`tier-legend__swatch tier-legend__swatch--${tier.key}`}
                aria-hidden="true"
              />
              {tier.label}: {formatPaiseWhole(tier.pricePaise)}
            </span>
          ))}
        </div>
      ) : null}

      {suggestionNote ? (
        <p className="suggestion-banner" role="status">
          {suggestionNote}
        </p>
      ) : null}

      <div className="stage" role="presentation">
        STAGE
      </div>

      {isLoading && seats.length === 0 ? (
        <p className="grid-loading">Loading seats...</p>
      ) : seats.length === 0 ? (
        <p className="grid-loading">No seats are configured for this show.</p>
      ) : (
        <div className="grid-scroll">
          <div className="seat-rows">
            {rows.map(([rowLabel, rowSeats]) => (
              <div key={rowLabel} className="seat-row">
                <div className="seat-row__label" aria-hidden="true">
                  {rowLabel}
                </div>
                <div className="seat-row__seats">
                  {rowSeats.map((seat) => (
                    <Seat
                      key={seat.id}
                      id={seat.id}
                      row={seat.row}
                      number={seat.number}
                      pricePaise={seat.pricePaise}
                      tierId={seat.tierId}
                      tierKey={seat.tierKey}
                      tierName={seat.tierName}
                      status={seat.status}
                      mine={seat.mine}
                      isSelected={selectedSet.has(seat.id)}
                      isBoughtByMe={mySoldSeatSet.has(seat.id)}
                      bookingDisabled={bookingDisabled}
                      onToggle={onToggleSeat}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
