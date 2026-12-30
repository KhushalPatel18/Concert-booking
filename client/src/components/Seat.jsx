import { memo } from 'react';
import { getTierForSeat } from '../tiers.js';
import { formatPaiseWhole } from '../format.js';

function SeatComponent({
  id,
  row,
  number,
  pricePaise,
  tierId,
  tierKey,
  tierName,
  status,
  mine,
  isSelected,
  isBoughtByMe,
  bookingDisabled,
  onToggle,
}) {
  const isAvailable = status === 'AVAILABLE' && !bookingDisabled;
  const priceLabel = formatPaiseWhole(pricePaise);
  const tier = getTierForSeat({ tierId, tierKey, tierName, pricePaise });

  let stateClass = `seat--available seat--tier-${tier.key}`;
  let stateText = 'available';
  let patternMark = '';

  if (status === 'SOLD') {
    if (isBoughtByMe) {
      stateClass = 'seat--sold-mine';
      stateText = 'sold to you';
      patternMark = '✓';
    } else {
      stateClass = 'seat--sold';
      stateText = 'sold';
      patternMark = '×';
    }
  } else if (status === 'BLOCKED') {
    stateClass = 'seat--blocked';
    stateText = 'unavailable';
    patternMark = '–';
  } else if (mine) {
    stateClass = 'seat--mine';
    stateText = 'held by you';
    patternMark = '●';
  } else if (status === 'HELD') {
    stateClass = 'seat--held-other';
    stateText = 'held by another user';
    patternMark = 'H';
  } else if (isSelected) {
    stateClass = `seat--available seat--tier-${tier.key} seat--selected`;
    stateText = 'selected';
  } else if (bookingDisabled) {
    stateClass = `seat--available seat--tier-${tier.key} seat--disabled`;
    stateText = 'booking unavailable';
  }

  const label = `Row ${row} seat ${number}, ${tier.label}, ${priceLabel}, ${stateText}`;

  return (
    <button
      type="button"
      className={`seat ${stateClass}`}
      title={label}
      aria-label={label}
      aria-pressed={isAvailable ? isSelected : undefined}
      aria-disabled={!isAvailable}
      onClick={() => {
        if (isAvailable) {
          onToggle(id);
        }
      }}
    >
      <span className="seat__num">{number}</span>
      {patternMark ? (
        <span className="seat__badge" aria-hidden="true">
          {patternMark}
        </span>
      ) : null}
    </button>
  );
}

const Seat = memo(SeatComponent);
export default Seat;
