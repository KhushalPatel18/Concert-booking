import { useMemo, useState } from 'react';
import Seat from './Seat.jsx';
import { getTierForSeat } from '../tiers.js';
import { formatPaiseWhole } from '../format.js';

const ZOOM_LEVELS = [0.75, 0.9, 1, 1.15, 1.3];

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
  const [zoomIndex, setZoomIndex] = useState(2); // 100%
  const zoom = ZOOM_LEVELS[zoomIndex];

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
    <section className="seatmap-card" aria-label="Interactive seat map">
      <div className="seatmap-toolbar">
        <form
          className="finder-form"
          onSubmit={(e) => {
            e.preventDefault();
            onSuggestSeats(findCount);
          }}
        >
          <label htmlFor="finder-count" className="muted" style={{ fontSize: '0.82rem' }}>
            Seats together
          </label>
          <select
            id="finder-count"
            className="field-input"
            value={findCount}
            disabled={isSuggesting || bookingDisabled}
            onChange={(e) => setFindCount(Number(e.target.value))}
          >
            {Array.from({ length: maxSeats }, (_, idx) => idx + 1).map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
          <button
            type="submit"
            className="btn btn--secondary btn--sm"
            disabled={isSuggesting || isLoading || bookingDisabled}
          >
            {isSuggesting ? 'Finding…' : `Find best ${findCount}`}
          </button>
        </form>

        <div className="zoom-controls" aria-label="Seat map zoom">
          <button
            type="button"
            aria-label="Zoom out seat map"
            disabled={zoomIndex === 0}
            onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
          >
            −
          </button>
          <span>{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            aria-label="Zoom in seat map"
            disabled={zoomIndex === ZOOM_LEVELS.length - 1}
            onClick={() => setZoomIndex((i) => Math.min(ZOOM_LEVELS.length - 1, i + 1))}
          >
            +
          </button>
        </div>
      </div>

      <div className="legend-row" aria-label="Seat status legend">
        <span className="legend-item">
          <span className="legend-swatch legend-swatch--available" aria-hidden="true" />
          Available ({counts.available})
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch--selected" aria-hidden="true">✓</span>
          Selected ({selectedSet.size})
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch--mine" aria-hidden="true">●</span>
          Your hold
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch--held-other" aria-hidden="true">H</span>
          Held ({counts.held})
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch--sold" aria-hidden="true">×</span>
          Sold ({counts.sold})
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch--sold-mine" aria-hidden="true">✓</span>
          Yours ({counts.soldMine})
        </span>
        {counts.blocked > 0 ? (
          <span className="legend-item">
            <span className="legend-swatch legend-swatch--blocked" aria-hidden="true">–</span>
            Unavailable ({counts.blocked})
          </span>
        ) : null}
      </div>

      {tierLegend.length > 0 ? (
        <div className="tier-strip" aria-label="Pricing tiers">
          {tierLegend.map((tier) => (
            <span key={`${tier.label}-${tier.pricePaise}`} className="tier-strip__item">
              <span className={`tier-dot tier-dot--${tier.key}`} aria-hidden="true" />
              <span>{tier.label}: <strong>{formatPaiseWhole(tier.pricePaise)}</strong></span>
            </span>
          ))}
        </div>
      ) : null}

      {suggestionNote ? (
        <div className="banner banner--info" role="status">
          <span>{suggestionNote}</span>
        </div>
      ) : null}

      <div className="stage-arc" role="presentation">
        STAGE
      </div>

      {isLoading && seats.length === 0 ? (
        <div style={{ padding: '24px 0', display: 'grid', gap: 10 }}>
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line skeleton-line--mid" />
          <div className="skeleton skeleton-line" />
        </div>
      ) : seats.length === 0 ? (
        <p className="panel__empty" style={{ textAlign: 'center', padding: '24px 0' }}>
          No seats are configured for this show.
        </p>
      ) : (
        <div className="seat-scroll">
          <div className="seat-zoom-stage" style={{ zoom }}>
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
        </div>
      )}
    </section>
  );
}
