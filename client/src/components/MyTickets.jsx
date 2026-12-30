const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
});

function formatPaise(paise) {
  return inrFormatter.format(paise / 100);
}

// Deterministic 9x9 QR-like visual matrix derived from the payment reference string.
function QrPattern({ seedText }) {
  const size = 9;
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const cells = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const isCorner =
        (x < 3 && y < 3) || (x >= size - 3 && y < 3) || (x < 3 && y >= size - 3);
      hash = Math.imul(hash ^ (x * 31 + y * 17), 16777619);
      const filled = isCorner ? x !== 1 || y !== 1 : (hash >>> 3) % 2 === 0;
      if (filled) {
        cells.push(<rect key={`${x}-${y}`} x={x * 6} y={y * 6} width="5" height="5" />);
      }
    }
  }

  return (
    <svg
      className="ticket-card__qr"
      viewBox="0 0 54 54"
      width="72"
      height="72"
      role="img"
      aria-label={`Ticket code ${seedText}`}
    >
      <rect x="0" y="0" width="54" height="54" fill="#ffffff" />
      <g fill="#0f172a">{cells}</g>
    </svg>
  );
}

function downloadTicketHtml(booking, activeUser) {
  const name = document.createElement('span');
  name.textContent = activeUser;
  const dateStr = new Date(booking.createdAt).toLocaleString();
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Concert Ticket - ${booking.holdId}</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 32px; background: #f8fafc; color: #0f172a; }
    .ticket { max-width: 480px; margin: 0 auto; background: #fff; border: 2px solid #0f172a; border-radius: 12px; padding: 24px; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    .row { display: flex; justify-content: space-between; margin: 10px 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
    .mono { font-family: monospace; font-size: 12px; }
  </style>
</head>
<body>
  <div class="ticket">
    <h1>Concert Live — 500-Seat Arena</h1>
    <div class="row"><strong>Name</strong><span>${name.innerHTML}</span></div>
    <div class="row"><strong>Seats</strong><span>${booking.seatIds.join(', ')}</span></div>
    <div class="row"><strong>Total Paid</strong><span>${formatPaise(booking.totalPaise)}</span></div>
    <div class="row"><strong>Payment Ref</strong><span class="mono">${booking.paymentReference}</span></div>
    <div class="row"><strong>Booked At</strong><span>${dateStr}</span></div>
  </div>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `ticket-${booking.holdId}.html`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function MyTickets({
  bookings,
  isLoading,
  error,
  activeUser,
  onRefresh,
  onBackToSeats,
}) {
  return (
    <section className="tickets-section" aria-label="My tickets">
      <div className="tickets-header">
        <div>
          <h2 className="panel__title">My bought tickets ({bookings.length})</h2>
          <span className="active-user-label">
            Showing confirmed bookings for <strong>{activeUser}</strong>
          </span>
        </div>
        <div className="panel__actions">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={isLoading}
            onClick={onRefresh}
          >
            {isLoading ? 'Refreshing...' : 'Refresh'}
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={onBackToSeats}
          >
            Back to seat map
          </button>
        </div>
      </div>

      {error ? (
        <p className="toast toast--error" role="alert">
          {error}
        </p>
      ) : null}

      {isLoading && bookings.length === 0 ? (
        <p className="grid-loading">Loading your tickets...</p>
      ) : bookings.length === 0 ? (
        <div className="panel">
          <h3 className="panel__subtitle">No tickets yet</h3>
          <p className="panel__empty">
            Paid bookings for <strong>{activeUser}</strong> will appear here. Select seats on the
            seat map, hold them, and complete payment to generate a ticket.
          </p>
        </div>
      ) : (
        <div className="tickets-grid">
          {bookings.map((booking) => (
            <article key={booking.holdId} className="ticket-card">
              <div className="ticket-card__main">
                <div className="ticket-card__show">Concert Live — 500-Seat Arena</div>
                <h3 className="ticket-card__seats">Seats: {booking.seatIds.join(', ')}</h3>
                <dl className="summary-list">
                  <div className="summary-list__row">
                    <dt>Total paid</dt>
                    <dd>{formatPaise(booking.totalPaise)}</dd>
                  </div>
                  <div className="summary-list__row">
                    <dt>Reference</dt>
                    <dd className="mono">{booking.paymentReference}</dd>
                  </div>
                  <div className="summary-list__row">
                    <dt>Purchased</dt>
                    <dd>{new Date(booking.createdAt).toLocaleString()}</dd>
                  </div>
                </dl>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => downloadTicketHtml(booking, activeUser)}
                >
                  Download ticket
                </button>
              </div>
              <QrPattern seedText={booking.paymentReference} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
