import { escapeHtml, formatPaise, formatShowDateTime, formatUtcTimestamp } from '../format.js';
import { Badge, EmptyState } from './ui.jsx';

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
  const cancelled = booking.event?.status === 'CANCELLED' || booking.show?.status === 'CANCELLED';

  const ticketRows = (booking.seats || []).map((seat) => `
    <div class="pass">
      <div>
        <div class="kicker">Digital Ticket</div>
        <div class="seat">Seat ${escapeHtml(seat.id)} · ${escapeHtml(seat.tierName || 'Standard')}</div>
        <div class="price">${escapeHtml(formatPaise(seat.pricePaise))}</div>
      </div>
      <div class="stub">
        <div class="kicker">Ticket Code</div>
        <div class="mono code">${escapeHtml(seat.ticketCode || seat.ticketId || seat.id)}</div>
      </div>
    </div>
  `).join('');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Encore Ticket — ${bookingRef}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; padding: 32px; background: #0c0c0e; color: #f5f2eb; }
    .card { max-width: 620px; margin: 0 auto; background: #141417; border: 1px solid #383842; border-radius: 16px; overflow: hidden; }
    .head { padding: 24px 28px; border-bottom: 1px solid #26262d; }
    .brand { color: #e86a33; font-family: Georgia, serif; font-size: 18px; margin-bottom: 12px; }
    h1 { margin: 0 0 4px; font-family: Georgia, serif; font-weight: 400; font-size: 28px; }
    .sub { color: #a1a1aa; margin: 0 0 12px; font-size: 14px; }
    .pill { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; background: ${cancelled ? '#3a1c1c' : '#182b23'}; color: ${cancelled ? '#f29b9b' : '#74d1a0'}; }
    .body { padding: 20px 28px; display: grid; grid-template-columns: 1fr 1fr; gap: 12px 20px; font-size: 13px; }
    .kicker { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: #71717a; margin-bottom: 2px; }
    .mono { font-family: ui-monospace, monospace; font-size: 12px; }
    .passes { padding: 18px 28px 24px; background: #0f0f12; border-top: 1px dashed #383842; display: grid; gap: 10px; }
    .pass { display: flex; justify-content: space-between; align-items: center; background: #1b1b20; border: 1px solid #383842; border-radius: 10px; padding: 12px 16px; }
    .seat { font-family: Georgia, serif; font-size: 18px; }
    .price { color: #a1a1aa; font-size: 13px; }
    .stub { border-left: 1px dashed #383842; padding-left: 16px; text-align: right; }
    .code { font-weight: 700; color: #f5f2eb; }
    .note { padding: 12px 28px 20px; margin: 0; font-size: 12px; color: #71717a; }
    @media print { body { background: #fff; color: #111; padding: 0; } .card, .passes, .pass { background: #fff; color: #111; border-color: #999; } .code { color: #111; } }
  </style>
</head>
<body>
  <div class="card">
    <div class="head">
      <div class="brand">Encore</div>
      <h1>${eventTitle}</h1>
      <p class="sub">${artist}${showLabel ? ` · ${showLabel}` : ''}</p>
      <span class="pill">${cancelled ? 'Event Cancelled' : 'Paid · Simulated'}</span>
    </div>
    <div class="body">
      <div><div class="kicker">Ticket Holder</div><div>${holderName}</div></div>
      <div><div class="kicker">Booking Reference</div><div class="mono">${bookingRef}</div></div>
      <div><div class="kicker">Show Date</div><div>${showDate}<br/><span class="kicker">${showUtc}</span></div></div>
      <div><div class="kicker">Venue</div><div>${venueLine}${addressLine ? `<br/><span class="kicker">${addressLine}</span>` : ''}</div></div>
      <div><div class="kicker">Total Paid (Simulated)</div><div>${total}</div></div>
      <div><div class="kicker">Payment Reference</div><div class="mono">${paymentRef}</div></div>
      <div><div class="kicker">Purchased</div><div>${purchasedAt}</div></div>
    </div>
    <div class="passes">${ticketRows}</div>
    <p class="note">Digital ticket generated for simulated payment confirmation. Present your ticket code at entry.</p>
  </div>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `encore-ticket-${String(booking.bookingReference || booking.holdId).replace(/[^A-Za-z0-9_-]/g, '')}.html`;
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
    <section aria-label="My tickets">
      <div className="tickets-header no-print">
        <div>
          <h1 className="section-heading" style={{ marginBottom: 2 }}>
            My Tickets
          </h1>
          <span className="muted" style={{ fontSize: '0.88rem' }}>
            {bookings.length} confirmed booking(s) for <strong>{activeUser}</strong>
          </span>
        </div>
        <div className="panel__actions">
          {bookings.length > 0 ? (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => window.print()}>
              Print tickets
            </button>
          ) : null}
          <button type="button" className="btn btn--secondary btn--sm" disabled={isLoading} onClick={onRefresh}>
            {isLoading ? 'Refreshing…' : 'Refresh'}
          </button>
          <button type="button" className="btn btn--primary btn--sm" onClick={onBackToConcerts}>
            Browse events
          </button>
        </div>
      </div>

      {error ? (
        <div className="banner banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn--secondary btn--sm" onClick={onRefresh}>Retry</button>
        </div>
      ) : null}

      {isLoading && bookings.length === 0 ? (
        <div className="panel">
          <div className="skeleton skeleton-line skeleton-line--title" style={{ marginBottom: 10 }} />
          <div className="skeleton skeleton-line skeleton-line--mid" />
        </div>
      ) : bookings.length === 0 ? (
        <EmptyState
          title="No tickets yet"
          message={`Confirmed bookings for ${activeUser} will appear here with unique ticket codes and printable passes.`}
          actionLabel="Explore concerts"
          onAction={onBackToConcerts}
        />
      ) : (
        <div className="tickets-stack">
          {bookings.map((booking) => {
            const cancelled =
              booking.event?.status === 'CANCELLED' || booking.show?.status === 'CANCELLED';
            return (
              <article key={booking.holdId} className="ticket-booking-card">
                <div className="ticket-booking-card__top">
                  {booking.event?.posterUrl ? (
                    <img
                      className="ticket-booking-card__poster"
                      src={booking.event.posterUrl}
                      alt={`${booking.event.title} poster`}
                      width="960"
                      height="540"
                    />
                  ) : null}
                  <div>
                    <div className="concert-card__badges">
                      <Badge tone="neutral">{booking.event?.genre || 'Concert'}</Badge>
                      {cancelled ? (
                        <Badge tone="danger">Event cancelled</Badge>
                      ) : (
                        <Badge tone="success">Paid · Simulated</Badge>
                      )}
                    </div>
                    <h2 className="ticket-booking-card__title">
                      {booking.event?.title || 'Concert Event'}
                    </h2>
                    <p className="ticket-booking-card__artist">
                      {booking.event?.artist}
                      {booking.show?.label ? ` · ${booking.show.label}` : ''}
                    </p>
                    <p className="ticket-booking-card__meta">
                      {formatShowDateTime(booking.show?.startsAt)}
                      {booking.show?.venue
                        ? ` · ${booking.show.venue.name}, ${booking.show.venue.city}`
                        : ''}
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
                    <div className="no-print">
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
                        <div className="digital-ticket__label">Digital Pass</div>
                        <div className="digital-ticket__seat">
                          Seat {seat.id} · {seat.tierName || 'Standard'}
                        </div>
                        <div className="digital-ticket__price">{formatPaise(seat.pricePaise)}</div>
                      </div>
                      <div className="digital-ticket__stub">
                        <span className="digital-ticket__label">Ticket Code</span>
                        <span className="mono digital-ticket__code">
                          {seat.ticketCode || seat.ticketId}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
