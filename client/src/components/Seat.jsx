import { memo } from 'react';
import { getTierForPrice } from '../tiers.js';

const inrWholeFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

function SeatComponent({
  id,
  row,
  number,
  pricePaise,
  status,
  mine,
  isSelected,
  isBoughtByMe,
  onToggle,
}) {
  const isAvailable = status === 'AVAILABLE';
  const priceLabel = inrWholeFormatter.format(pricePaise / 100);
  const tier = getTierForPrice(pricePaise);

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
