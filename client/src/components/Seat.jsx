import { memo } from 'react';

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
  onToggle,
}) {
  const isAvailable = status === 'AVAILABLE';
  const priceLabel = inrWholeFormatter.format(pricePaise / 100);

  let stateClass = 'seat--available';
  let stateText = 'available';
  let patternMark = '';

  if (status === 'SOLD') {
    stateClass = 'seat--sold';
    stateText = 'sold';
    patternMark = '×';
  } else if (mine) {
    stateClass = 'seat--mine';
    stateText = 'held by you';
    patternMark = '●';
  } else if (status === 'HELD') {
    stateClass = 'seat--held-other';
    stateText = 'held by another user';
    patternMark = 'H';
  } else if (isSelected) {
    stateClass = 'seat--available seat--selected';
    stateText = 'selected';
  }

  const label = `Row ${row} seat ${number}, ${priceLabel}, ${stateText}`;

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
