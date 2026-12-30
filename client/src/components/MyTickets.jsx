import { escapeHtml, formatPaise, formatShowDateTime, formatUtcTimestamp } from '../format.js';

// Deterministic 9x9 QR-like visual matrix derived from the ticket or booking reference.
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
      width="68"
      height="68"
      role="img"
      aria-label={`Ticket code ${seedText}`}
    >
      <rect x="0" y="0" width="54" height="54" fill="#ffffff" />
      <g fill="#0f172a">{cells}</g>
    </svg>
  );
}

function downloadTicketHtml(booking, activeUser) {
  const eventTitle = escapeHtml(booking.event?.title || 'Concert Ticket');
  const artist = escapeHtml(booking.event?.artist || '');
  const showLabel = escapeHtml(booking.show?.label || '');
  const venueLine = escapeHtml(
    booking.show?.venue
      ? `${booking.show.venue.name}, ${booking.show.venue.city}`
      : 'Concert Venue'
  );
  const addressLine = escapeHtml(booking.show?.venue?.address || '');
  const showDate = escapeHtml(formatShowDateTime(booking.show?.startsAt));
  const showUtc = escapeHtml(formatUtcTimestamp(booking.show?.startsAt));
  const purchasedAt = escapeHtml(formatShowDateTime(booking.createdAt));
  const holderName = escapeHtml(activeUser);
  const bookingRef = escapeHtml(booking.bookingReference || booking.holdId);
  const paymentRef = escapeHtml(booking.paymentReference || '');
  const total = escapeHtml(formatPaise(booking.totalPaise));

  const ticketRows = (booking.seats || []).map((seat) => `
    <div class="seat-ticket">
      <div><strong>Seat ${escapeHtml(seat.id)}</strong> · ${escapeHtml(seat.tierName || 'Standard')}</div>
      <div class="mono">Ticket ID: ${escapeHtml(seat.ticketCode || seat.ticketId || seat.id)}</div>
      <div>${escapeHtml(formatPaise(seat.pricePaise))}</div>
    </div>
  `).join('');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Ticket - ${bookingRef}</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 32px; background: #f8fafc; color: #0f172a; }
    .ticket { max-width: 560px; margin: 0 auto; background: #fff; border: 2px solid #0f172a; border-radius: 12px; padding: 24px; }
    h1 { margin: 0 0 4px; font-size: 22px; }
    .sub { color: #475569; margin: 0 0 16px; font-size: 14px; }
    .row { display: flex; justify-content: space-between; gap: 12px; margin: 9px 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; font-size: 14px; }
    .mono { font-family: ui-monospace, monospace; font-size: 12px; }
    .seat-list { margin-top: 16px; display: grid; gap: 8px; }
    .seat-ticket { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; font-size: 13px; }
    .note { margin-top: 16px; font-size: 12px; color: #64748b; }
  </style>
</head>
<body>
  <div class="ticket">
    <h1>${eventTitle}</h1>
    <p class="sub">${artist}${showLabel ? ` · ${showLabel}` : ''}</p>
    <div class="row"><strong>Ticket holder</strong><span>${holderName}</span></div>
    <div class="row"><strong>Booking ref</strong><span class="mono">${bookingRef}</span></div>
    <div class="row"><strong>Show date</strong><span>${showDate} (${showUtc})</span></div>
    <div class="row"><strong>Venue</strong><span>${venueLine}</span></div>
    ${addressLine ? `<div class="row"><strong>Address</strong><span>${addressLine}</span></div>` : ''}
    <div class="row"><strong>Payment status</strong><span>PAID (Simulated)</span></div>
    <div class="row"><strong>Payment ref</strong><span class="mono">${paymentRef}</span></div>
    <div class="row"><strong>Total paid</strong><span>${total}</span></div>
    <div class="row"><strong>Purchased at</strong><span>${purchasedAt}</span></div>
    <div class="seat-list">${ticketRows}</div>
    <p class="note">Digital ticket generated for simulated payment confirmation. Print or save for reference.</p>
  </div>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `ticket-${String(booking.bookingReference || booking.holdId).replace(/[^A-Za-z0-9_-]/g, '')}.html`;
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
  onBackToConcerts,
}) {
  return (
    <section className="tickets-section" aria-label="My tickets">
      <div className="tickets-header no-print">
        <div>
          <h2 className="panel__title">My Tickets ({bookings.length})</h2>
          <span className="active-user-label">
            Confirmed bookings for <strong>{activeUser}</strong>
          </span>
        </div>
        <div className="panel__actions">
          {bookings.length > 0 ? (
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => window.print()}
            >
              Print tickets
            </button>
          ) : null}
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
            onClick={onBackToConcerts}
          >
            Browse concerts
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
            Paid bookings for <strong>{activeUser}</strong> will appear here. Discover a concert,
            pick a show and seats, hold them, and complete simulated checkout to generate digital tickets.
          </p>
        </div>
      ) : (
        <div className="tickets-stack">
          {bookings.map((booking) => (
            <article key={booking.holdId} className="ticket-booking-card">
              <div className="ticket-booking-card__top">
                {booking.event?.posterUrl ? (
                  <img
                    className="ticket-booking-card__poster"
                    src={booking.event.posterUrl}
                    alt={`${booking.event.title} poster`}
                  />
                ) : null}
                <div className="ticket-booking-card__info">
                  <div className="ticket-card__show">
                    {booking.event?.genre || 'Concert'}
                    {booking.event?.status === 'CANCELLED' || booking.show?.status === 'CANCELLED' ? (
                      <span className="badge badge--cancelled">CANCELLED</span>
                    ) : (
                      <span className="badge badge--paid">PAID · SIMULATED</span>
                    )}
                  </div>
                  <h3 className="ticket-booking-card__title">
                    {booking.event?.title || 'Concert Live'}
                  </h3>
                  <p className="ticket-booking-card__artist">
                    {booking.event?.artist}
                    {booking.show?.label ? ` · ${booking.show.label}` : ''}
                  </p>
                  <p className="ticket-booking-card__meta">
                    {formatShowDateTime(booking.show?.startsAt)}
                    {booking.show?.venue ? ` · ${booking.show.venue.name}, ${booking.show.venue.city}` : ''}
                  </p>
                  <dl className="ticket-meta-grid">
                    <div>
                      <dt>Booking ref</dt>
                      <dd className="mono">{booking.bookingReference || booking.holdId}</dd>
                    </div>
                    <div>
                      <dt>Payment status</dt>
                      <dd>{booking.paymentStatus || 'PAID'} (Simulated)</dd>
                    </div>
                    <div>
                      <dt>Total paid</dt>
                      <dd>{formatPaise(booking.totalPaise)}</dd>
                    </div>
                    <div>
                      <dt>Payment ref</dt>
                      <dd className="mono">{booking.paymentReference}</dd>
                    </div>
                    <div>
                      <dt>Purchased</dt>
                      <dd>{formatShowDateTime(booking.createdAt)}</dd>
                    </div>
                  </dl>
                  <div className="no-print ticket-booking-card__actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => downloadTicketHtml(booking, activeUser)}
                    >
                      Download ticket
                    </button>
                  </div>
                </div>
              </div>

              <div className="digital-tickets-grid">
                {(booking.seats || []).map((seat) => (
                  <div key={seat.ticketCode || seat.id} className="digital-ticket">
                    <div>
                      <div className="digital-ticket__label">Digital Ticket</div>
                      <div className="digital-ticket__seat">
                        Seat {seat.id} · {seat.tierName || 'Standard'}
                      </div>
                      <div className="mono digital-ticket__code">
                        {seat.ticketCode || seat.ticketId}
                      </div>
                      <div className="digital-ticket__price">{formatPaise(seat.pricePaise)}</div>
                    </div>
                    <QrPattern seedText={seat.ticketCode || `${booking.bookingReference}-${seat.id}`} />
                  </div>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
