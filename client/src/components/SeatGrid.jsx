import { useMemo } from 'react';
import Seat from './Seat.jsx';

export default function SeatGrid({ seats, selectedSet, isLoading, onToggleSeat }) {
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

  return (
    <section className="grid-section" aria-label="Seat map">
      <div className="legend" aria-label="Seat status legend">
        <span className="legend__item">
          <span className="legend__swatch legend__swatch--available" aria-hidden="true" />
          Available
        </span>
        <span className="legend__item">
          <span className="legend__swatch legend__swatch--selected" aria-hidden="true" />
          Selected
        </span>
        <span className="legend__item">
          <span className="legend__swatch legend__swatch--mine" aria-hidden="true">
            ●
          </span>
          Held by you
        </span>
        <span className="legend__item">
          <span className="legend__swatch legend__swatch--held-other" aria-hidden="true">
            H
          </span>
          Held by other
        </span>
        <span className="legend__item">
          <span className="legend__swatch legend__swatch--sold" aria-hidden="true">
            ×
          </span>
          Sold
        </span>
      </div>

      <div className="stage" role="presentation">
        STAGE
      </div>

      {isLoading && seats.length === 0 ? (
        <p className="grid-loading">Loading seats...</p>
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
                      status={seat.status}
                      mine={seat.mine}
                      isSelected={selectedSet.has(seat.id)}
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
