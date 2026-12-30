import { useCallback, useEffect, useState } from 'react';
import {
  createAdminConcert,
  createAdminShow,
  createAdminVenue,
  fetchAdminBookings,
  fetchAdminConcerts,
  fetchAdminInventory,
  fetchAdminOverview,
  fetchAdminShows,
  fetchAdminVenues,
  updateAdminConcert,
  updateAdminSeats,
  updateAdminShow,
  updateAdminTier,
  updateAdminVenue,
} from '../api.js';
import {
  POSTER_PRESETS,
  formatPaise,
  formatShowDateTime,
  fromDatetimeLocalToIso,
  toDatetimeLocalValue,
} from '../format.js';
import { Badge, ConfirmModal } from './ui.jsx';

const EMPTY_CONCERT = {
  title: '',
  artist: '',
  genre: '',
  description: '',
  posterUrl: POSTER_PRESETS[0].url,
  featured: false,
};

const EMPTY_VENUE = { name: '', city: '', address: '' };

function defaultShowForm(concerts, venues) {
  const start = new Date(Date.now() + 21 * 24 * 3600 * 1000);
  const opens = new Date(Date.now() - 3600 * 1000);
  return {
    eventId: concerts[0]?.id || '',
    venueId: venues[0]?.id || '',
    label: 'Evening Show',
    startsAt: toDatetimeLocalValue(start.toISOString()),
    bookingOpensAt: toDatetimeLocalValue(opens.toISOString()),
    bookingClosesAt: toDatetimeLocalValue(start.toISOString()),
    status: 'ON_SALE',
    seatRows: 6,
    seatsPerRow: 12,
    premiumPricePaise: 400000,
    standardPricePaise: 220000,
    economyPricePaise: 120000,
  };
}

function buildInitialTiers(seatRows, premium, standard, economy) {
  const rows = Number(seatRows);
  const endChar = String.fromCharCode(64 + rows);
  if (rows <= 2) {
    return [{ key: 'premium', name: 'Premium', pricePaise: Number(premium), rowStart: 'A', rowEnd: endChar }];
  }
  if (rows <= 4) {
    return [
      { key: 'premium', name: 'Premium', pricePaise: Number(premium), rowStart: 'A', rowEnd: 'B' },
      { key: 'standard', name: 'Standard', pricePaise: Number(standard), rowStart: 'C', rowEnd: endChar },
    ];
  }
  const pEnd = rows >= 6 ? 'B' : 'A';
  const sStart = String.fromCharCode(pEnd.charCodeAt(0) + 1);
  const sEnd = String.fromCharCode(Math.min(64 + rows - 1, sStart.charCodeAt(0) + 1));
  const eStart = String.fromCharCode(sEnd.charCodeAt(0) + 1);
  return [
    { key: 'premium', name: 'Premium', pricePaise: Number(premium), rowStart: 'A', rowEnd: pEnd },
    { key: 'standard', name: 'Standard', pricePaise: Number(standard), rowStart: sStart, rowEnd: sEnd },
    { key: 'economy', name: 'Economy', pricePaise: Number(economy), rowStart: eStart, rowEnd: endChar },
  ];
}

function statusTone(status) {
  if (status === 'PUBLISHED' || status === 'ON_SALE' || status === 'PAID') return 'success';
  if (status === 'CANCELLED' || status === 'SOLD_OUT') return 'danger';
  if (status === 'ACTIVE' || status === 'SCHEDULED') return 'warning';
  return 'neutral';
}

export default function AdminDashboard({ session, showToast }) {
  const [tab, setTab] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [concerts, setConcerts] = useState([]);
  const [venues, setVenues] = useState([]);
  const [shows, setShows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmState, setConfirmState] = useState(null);

  const [editingConcertId, setEditingConcertId] = useState(null);
  const [concertForm, setConcertForm] = useState(EMPTY_CONCERT);

  const [editingVenueId, setEditingVenueId] = useState(null);
  const [venueForm, setVenueForm] = useState(EMPTY_VENUE);

  const [showForm, setShowForm] = useState(() => defaultShowForm([], []));
  const [selectedInvShowId, setSelectedInvShowId] = useState('');
  const [inventory, setInventory] = useState(null);
  const [invSelectedSeats, setInvSelectedSeats] = useState([]);
  const [invTargetTierId, setInvTargetTierId] = useState('');
  const [tierDrafts, setTierDrafts] = useState({});

  const [bookingFilters, setBookingFilters] = useState({ q: '', showId: '', status: 'PAID', page: 1 });
  const [bookingsData, setBookingsData] = useState({ items: [], total: 0, page: 1, pageSize: 20, totalPages: 1 });

  const loadCore = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, c, v, s] = await Promise.all([
        fetchAdminOverview(),
        fetchAdminConcerts(),
        fetchAdminVenues(),
        fetchAdminShows(),
      ]);
      setOverview(ov);
      setConcerts(c.concerts || []);
      setVenues(v.venues || []);
      setShows(s.shows || []);
      setShowForm((prev) => ({
        ...prev,
        eventId: prev.eventId || c.concerts?.[0]?.id || '',
        venueId: prev.venueId || v.venues?.[0]?.id || '',
      }));
      setSelectedInvShowId((prev) => prev || s.shows?.[0]?.id || '');
    } catch (err) {
      showToast('error', err?.message || 'Failed to load admin data.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  const loadInventory = useCallback(async (showId) => {
    if (!showId) return;
    try {
      const data = await fetchAdminInventory(showId);
      setInventory(data);
      setInvSelectedSeats([]);
      setInvTargetTierId(data.pricingTiers?.[0]?.id || '');
      const drafts = {};
      for (const tier of data.pricingTiers || []) {
        drafts[tier.id] = { name: tier.name, pricePaise: String(tier.pricePaise) };
      }
      setTierDrafts(drafts);
    } catch (err) {
      showToast('error', err?.message || 'Failed to load show inventory.');
    }
  }, [showToast]);

  const loadBookings = useCallback(async (filters) => {
    try {
      const data = await fetchAdminBookings({ ...filters, pageSize: 20 });
      setBookingsData(data);
    } catch (err) {
      showToast('error', err?.message || 'Failed to load bookings.');
    }
  }, [showToast]);

  useEffect(() => { loadCore(); }, [loadCore]);
  useEffect(() => {
    if (tab === 'shows' && selectedInvShowId) loadInventory(selectedInvShowId);
  }, [tab, selectedInvShowId, loadInventory]);
  useEffect(() => {
    if (tab === 'bookings') loadBookings(bookingFilters);
  }, [tab, bookingFilters, loadBookings]);

  async function runAction(fn, successMsg) {
    setBusy(true);
    try {
      await fn();
      if (successMsg) showToast('info', successMsg);
      await loadCore();
      if (tab === 'shows' && selectedInvShowId) await loadInventory(selectedInvShowId);
      if (tab === 'bookings') await loadBookings(bookingFilters);
    } catch (err) {
      showToast('error', err?.message || 'Operation failed.');
    } finally {
      setBusy(false);
      setConfirmState(null);
    }
  }

  function requestConcertStatus(concert, status) {
    if (['CANCELLED', 'ARCHIVED', 'DRAFT'].includes(status)) {
      const verb = status === 'CANCELLED' ? 'Cancel' : status === 'ARCHIVED' ? 'Archive' : 'Unpublish';
      setConfirmState({
        title: `${verb} "${concert.title}"?`,
        message:
          status === 'DRAFT'
            ? 'Customers will no longer see this concert during discovery. Existing confirmed bookings remain preserved.'
            : 'Active holds will block this change. Existing confirmed bookings will be preserved and never deleted.',
        confirmLabel: verb,
        danger: status === 'CANCELLED',
        onConfirm: () => runAction(
          () => updateAdminConcert(session, concert.id, { status }),
          `${concert.title} updated to ${status}.`
        ),
      });
      return;
    }
    runAction(
      () => updateAdminConcert(session, concert.id, { status }),
      `${concert.title} published.`
    );
  }

  function requestShowStatus(show, status) {
    if (['CANCELLED', 'ARCHIVED'].includes(status)) {
      const verb = status === 'CANCELLED' ? 'Cancel' : 'Archive';
      setConfirmState({
        title: `${verb} show "${show.label || show.id}"?`,
        message: 'Changes are rejected if customers have active holds. Confirmed booking records remain preserved.',
        confirmLabel: verb,
        danger: status === 'CANCELLED',
        onConfirm: () => runAction(
          () => updateAdminShow(session, show.id, { status }),
          `Show updated to ${status}.`
        ),
      });
      return;
    }
    runAction(() => updateAdminShow(session, show.id, { status }), `Show updated to ${status}.`);
  }

  async function handleSaveConcert(e) {
    e.preventDefault();
    await runAction(async () => {
      if (editingConcertId) await updateAdminConcert(session, editingConcertId, concertForm);
      else await createAdminConcert(session, concertForm);
      setEditingConcertId(null);
      setConcertForm(EMPTY_CONCERT);
    }, editingConcertId ? 'Concert updated.' : 'Concert created as draft.');
  }

  async function handleSaveVenue(e) {
    e.preventDefault();
    await runAction(async () => {
      if (editingVenueId) await updateAdminVenue(session, editingVenueId, venueForm);
      else await createAdminVenue(session, venueForm);
      setEditingVenueId(null);
      setVenueForm(EMPTY_VENUE);
    }, editingVenueId ? 'Venue updated.' : 'Venue created.');
  }

  async function handleCreateShow(e) {
    e.preventDefault();
    const tiers = buildInitialTiers(
      showForm.seatRows,
      showForm.premiumPricePaise,
      showForm.standardPricePaise,
      showForm.economyPricePaise
    );
    await runAction(async () => {
      const res = await createAdminShow(session, {
        eventId: showForm.eventId,
        venueId: showForm.venueId,
        label: showForm.label,
        startsAt: fromDatetimeLocalToIso(showForm.startsAt),
        bookingOpensAt: fromDatetimeLocalToIso(showForm.bookingOpensAt),
        bookingClosesAt: fromDatetimeLocalToIso(showForm.bookingClosesAt),
        status: showForm.status,
        seatRows: Number(showForm.seatRows),
        seatsPerRow: Number(showForm.seatsPerRow),
        tiers,
      });
      setSelectedInvShowId(res.show.id);
      setShowForm(defaultShowForm(concerts, venues));
    }, 'Show created with seat inventory.');
  }

  async function handleSaveTier(tierId) {
    const draft = tierDrafts[tierId];
    if (!draft || !selectedInvShowId) return;
    await runAction(
      () => updateAdminTier(session, selectedInvShowId, tierId, {
        name: draft.name,
        pricePaise: Number(draft.pricePaise),
      }),
      'Pricing tier updated across eligible unsold seats.'
    );
  }

  async function handleSeatBatch(action) {
    if (!selectedInvShowId || invSelectedSeats.length === 0) return;
    const payload = { action, seatIds: invSelectedSeats };
    if (action === 'SET_TIER') payload.tierId = invTargetTierId;
    await runAction(
      () => updateAdminSeats(session, selectedInvShowId, payload),
      `Updated ${invSelectedSeats.length} seat(s).`
    );
  }

  function toggleInvSeat(seatId) {
    setInvSelectedSeats((prev) =>
      prev.includes(seatId) ? prev.filter((id) => id !== seatId) : [...prev, seatId]
    );
  }

  const maxRevenue = Math.max(
    1,
    ...((overview?.perShow || []).map((row) => row.revenuePaise || 0))
  );

  return (
    <div className="admin-shell" aria-label="Admin dashboard">
      <aside className="admin-sidebar" aria-label="Admin sections">
        <div className="admin-sidebar__title">Admin Console</div>
        {[
          ['overview', 'Overview'],
          ['concerts', 'Concerts'],
          ['venues', 'Venues'],
          ['shows', 'Shows & Inventory'],
          ['bookings', 'Bookings'],
        ].map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`admin-nav-btn ${tab === key ? 'admin-nav-btn--active' : ''}`}
            onClick={() => setTab(key)}
          >
            <span>{label}</span>
          </button>
        ))}
      </aside>

      <div className="admin-main">
        <div className="admin-page-head">
          <h1>Admin Dashboard</h1>
          <span className="muted" style={{ fontSize: '0.84rem' }}>
            Live PostgreSQL metrics · Simulated revenue only
          </span>
        </div>

        {loading && !overview ? (
          <div className="panel">
            <div className="skeleton skeleton-line skeleton-line--title" style={{ marginBottom: 10 }} />
            <div className="skeleton skeleton-line skeleton-line--mid" />
          </div>
        ) : null}

        {tab === 'overview' && overview ? (
          <>
            <div className="kpi-grid">
              <div className="kpi-card">
                <span className="kpi-card__label">Total concerts</span>
                <strong className="kpi-card__value">{overview.totalConcerts}</strong>
                <span className="kpi-card__hint">
                  {overview.publishedConcerts} published · {overview.draftConcerts} draft
                </span>
              </div>
              <div className="kpi-card">
                <span className="kpi-card__label">Upcoming shows</span>
                <strong className="kpi-card__value">{overview.upcomingShows}</strong>
                <span className="kpi-card__hint">{overview.totalShows} total scheduled</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-card__label">Tickets sold</span>
                <strong className="kpi-card__value">{overview.ticketsSold}</strong>
                <span className="kpi-card__hint">{overview.heldSeats} currently held</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-card__label">Simulated revenue</span>
                <strong className="kpi-card__value">{formatPaise(overview.simulatedRevenuePaise)}</strong>
                <span className="kpi-card__hint">Demo checkout ledger</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-card__label">Occupancy</span>
                <strong className="kpi-card__value">{overview.occupancyPercent}%</strong>
                <span className="kpi-card__hint">
                  {overview.availableSeats} avail · {overview.blockedSeats} blocked
                </span>
              </div>
            </div>

            <div className="admin-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <div className="panel">
                <div className="panel__header">
                  <h3 className="panel__subtitle">Show occupancy</h3>
                </div>
                <div className="chart-list">
                  {overview.perShow.map((row) => (
                    <div key={`occ-${row.id}`} className="chart-row">
                      <span className="chart-row__label" title={`${row.eventTitle} — ${row.label || ''}`}>
                        {row.eventTitle}
                      </span>
                      <div className="chart-track">
                        <div className="chart-fill" style={{ width: `${row.occupancyPercent}%` }} />
                      </div>
                      <span className="chart-row__val">{row.occupancyPercent}%</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="panel">
                <div className="panel__header">
                  <h3 className="panel__subtitle">Simulated revenue by show</h3>
                </div>
                <div className="chart-list">
                  {overview.perShow.map((row) => (
                    <div key={`rev-${row.id}`} className="chart-row">
                      <span className="chart-row__label" title={`${row.eventTitle} — ${row.label || ''}`}>
                        {row.eventTitle}
                      </span>
                      <div className="chart-track">
                        <div
                          className="chart-fill chart-fill--muted"
                          style={{ width: `${Math.round(((row.revenuePaise || 0) / maxRevenue) * 100)}%` }}
                        />
                      </div>
                      <span className="chart-row__val">{formatPaise(row.revenuePaise)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="panel">
              <h3 className="panel__subtitle">Show performance</h3>
              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Concert</th>
                      <th>Show / Date</th>
                      <th>Venue</th>
                      <th>Status</th>
                      <th>Sold / Total</th>
                      <th>Held</th>
                      <th>Occupancy</th>
                      <th>Sim. Revenue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.perShow.map((row) => (
                      <tr key={row.id}>
                        <td>{row.eventTitle}</td>
                        <td>
                          <div>{row.label || 'Live Show'}</div>
                          <small className="muted">{formatShowDateTime(row.startsAt)}</small>
                        </td>
                        <td>{row.venueName}, {row.venueCity}</td>
                        <td><Badge tone={statusTone(row.status)}>{row.status}</Badge></td>
                        <td>{row.sold} / {row.total}</td>
                        <td>{row.held}</td>
                        <td>{row.occupancyPercent}%</td>
                        <td>{formatPaise(row.revenuePaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : null}

        {tab === 'concerts' ? (
          <div className="admin-grid">
            <form className="panel admin-form" onSubmit={handleSaveConcert}>
              <h3 className="panel__subtitle">{editingConcertId ? 'Edit concert' : 'Create concert'}</h3>
              <label className="field-label">Title
                <input className="field-input" required maxLength={160}
                  value={concertForm.title}
                  onChange={(e) => setConcertForm({ ...concertForm, title: e.target.value })} />
              </label>
              <label className="field-label">Artist
                <input className="field-input" required maxLength={160}
                  value={concertForm.artist}
                  onChange={(e) => setConcertForm({ ...concertForm, artist: e.target.value })} />
              </label>
              <label className="field-label">Genre
                <input className="field-input" required maxLength={80}
                  value={concertForm.genre}
                  onChange={(e) => setConcertForm({ ...concertForm, genre: e.target.value })} />
              </label>
              <label className="field-label">Description
                <textarea className="field-input" rows={3} required maxLength={4000}
                  value={concertForm.description}
                  onChange={(e) => setConcertForm({ ...concertForm, description: e.target.value })} />
              </label>
              <label className="field-label">Poster artwork
                <select className="field-input"
                  value={concertForm.posterUrl}
                  onChange={(e) => setConcertForm({ ...concertForm, posterUrl: e.target.value })}>
                  {POSTER_PRESETS.map((p) => (
                    <option key={p.url} value={p.url}>{p.label}</option>
                  ))}
                </select>
              </label>
              <label className="checkbox-row">
                <input type="checkbox"
                  checked={concertForm.featured}
                  onChange={(e) => setConcertForm({ ...concertForm, featured: e.target.checked })} />
                <span>Featured on homepage</span>
              </label>
              <div className="panel__actions">
                <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>
                  {editingConcertId ? 'Save changes' : 'Create draft'}
                </button>
                {editingConcertId ? (
                  <button type="button" className="btn btn--ghost btn--sm"
                    onClick={() => { setEditingConcertId(null); setConcertForm(EMPTY_CONCERT); }}>
                    Cancel
                  </button>
                ) : null}
              </div>
            </form>

            <div className="panel">
              <h3 className="panel__subtitle">All concerts ({concerts.length})</h3>
              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Concert</th>
                      <th>Status</th>
                      <th>Shows</th>
                      <th>Sold</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {concerts.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.title}</strong>
                          <div><small className="muted">{c.artist} · {c.genre}</small></div>
                        </td>
                        <td><Badge tone={statusTone(c.status)}>{c.status}</Badge></td>
                        <td>{c.showCount}</td>
                        <td>{c.ticketsSold}</td>
                        <td>
                          <div className="action-row">
                            <button type="button" className="btn btn--secondary btn--sm" disabled={busy}
                              onClick={() => {
                                setEditingConcertId(c.id);
                                setConcertForm({
                                  title: c.title,
                                  artist: c.artist,
                                  genre: c.genre,
                                  description: c.description,
                                  posterUrl: c.posterUrl,
                                  featured: c.featured,
                                });
                              }}>
                              Edit
                            </button>
                            {c.status !== 'PUBLISHED' && c.status !== 'ARCHIVED' ? (
                              <button type="button" className="btn btn--primary btn--sm" disabled={busy}
                                onClick={() => requestConcertStatus(c, 'PUBLISHED')}>
                                Publish
                              </button>
                            ) : null}
                            {c.status === 'PUBLISHED' ? (
                              <button type="button" className="btn btn--ghost btn--sm" disabled={busy}
                                onClick={() => requestConcertStatus(c, 'DRAFT')}>
                                Unpublish
                              </button>
                            ) : null}
                            {c.status !== 'CANCELLED' && c.status !== 'ARCHIVED' ? (
                              <button type="button" className="btn btn--danger btn--sm" disabled={busy}
                                onClick={() => requestConcertStatus(c, 'CANCELLED')}>
                                Cancel
                              </button>
                            ) : null}
                            {c.status !== 'ARCHIVED' ? (
                              <button type="button" className="btn btn--ghost btn--sm" disabled={busy}
                                onClick={() => requestConcertStatus(c, 'ARCHIVED')}>
                                Archive
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : null}

        {tab === 'venues' ? (
          <div className="admin-grid">
            <form className="panel admin-form" onSubmit={handleSaveVenue}>
              <h3 className="panel__subtitle">{editingVenueId ? 'Edit venue' : 'Add venue'}</h3>
              <label className="field-label">Venue name
                <input className="field-input" required maxLength={150}
                  value={venueForm.name}
                  onChange={(e) => setVenueForm({ ...venueForm, name: e.target.value })} />
              </label>
              <label className="field-label">City
                <input className="field-input" required maxLength={100}
                  value={venueForm.city}
                  onChange={(e) => setVenueForm({ ...venueForm, city: e.target.value })} />
              </label>
              <label className="field-label">Address
                <textarea className="field-input" rows={2} required maxLength={300}
                  value={venueForm.address}
                  onChange={(e) => setVenueForm({ ...venueForm, address: e.target.value })} />
              </label>
              <div className="panel__actions">
                <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>
                  {editingVenueId ? 'Save venue' : 'Create venue'}
                </button>
                {editingVenueId ? (
                  <button type="button" className="btn btn--ghost btn--sm"
                    onClick={() => { setEditingVenueId(null); setVenueForm(EMPTY_VENUE); }}>
                    Cancel
                  </button>
                ) : null}
              </div>
            </form>

            <div className="panel">
              <h3 className="panel__subtitle">Venues ({venues.length})</h3>
              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Venue</th>
                      <th>City</th>
                      <th>Address</th>
                      <th>Shows</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {venues.map((v) => (
                      <tr key={v.id}>
                        <td><strong>{v.name}</strong></td>
                        <td>{v.city}</td>
                        <td>{v.address}</td>
                        <td>{v.showCount}</td>
                        <td>
                          <button type="button" className="btn btn--secondary btn--sm" disabled={busy}
                            onClick={() => {
                              setEditingVenueId(v.id);
                              setVenueForm({ name: v.name, city: v.city, address: v.address });
                            }}>
                            Edit
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : null}

        {tab === 'shows' ? (
          <>
            <div className="admin-grid">
              <form className="panel admin-form" onSubmit={handleCreateShow}>
                <h3 className="panel__subtitle">Schedule new show</h3>
                <label className="field-label">Concert
                  <select className="field-input" required value={showForm.eventId}
                    onChange={(e) => setShowForm({ ...showForm, eventId: e.target.value })}>
                    {concerts.map((c) => (
                      <option key={c.id} value={c.id}>{c.title} ({c.status})</option>
                    ))}
                  </select>
                </label>
                <label className="field-label">Venue
                  <select className="field-input" required value={showForm.venueId}
                    onChange={(e) => setShowForm({ ...showForm, venueId: e.target.value })}>
                    {venues.map((v) => (
                      <option key={v.id} value={v.id}>{v.name} — {v.city}</option>
                    ))}
                  </select>
                </label>
                <label className="field-label">Show label
                  <input className="field-input" maxLength={120} value={showForm.label}
                    onChange={(e) => setShowForm({ ...showForm, label: e.target.value })} />
                </label>
                <label className="field-label">Starts at (local)
                  <input type="datetime-local" className="field-input" required value={showForm.startsAt}
                    onChange={(e) => setShowForm({ ...showForm, startsAt: e.target.value })} />
                </label>
                <div className="form-row-2">
                  <label className="field-label">Booking opens
                    <input type="datetime-local" className="field-input" required value={showForm.bookingOpensAt}
                      onChange={(e) => setShowForm({ ...showForm, bookingOpensAt: e.target.value })} />
                  </label>
                  <label className="field-label">Booking closes
                    <input type="datetime-local" className="field-input" required value={showForm.bookingClosesAt}
                      onChange={(e) => setShowForm({ ...showForm, bookingClosesAt: e.target.value })} />
                  </label>
                </div>
                <div className="form-row-2">
                  <label className="field-label">Rows (1–26)
                    <input type="number" className="field-input" min={1} max={26} required value={showForm.seatRows}
                      onChange={(e) => setShowForm({ ...showForm, seatRows: e.target.value })} />
                  </label>
                  <label className="field-label">Seats/row (1–100)
                    <input type="number" className="field-input" min={1} max={100} required value={showForm.seatsPerRow}
                      onChange={(e) => setShowForm({ ...showForm, seatsPerRow: e.target.value })} />
                  </label>
                </div>
                <div className="form-row-3">
                  <label className="field-label">Premium (paise)
                    <input type="number" className="field-input" min={100} step={100} required value={showForm.premiumPricePaise}
                      onChange={(e) => setShowForm({ ...showForm, premiumPricePaise: e.target.value })} />
                  </label>
                  <label className="field-label">Standard (paise)
                    <input type="number" className="field-input" min={100} step={100} required value={showForm.standardPricePaise}
                      onChange={(e) => setShowForm({ ...showForm, standardPricePaise: e.target.value })} />
                  </label>
                  <label className="field-label">Economy (paise)
                    <input type="number" className="field-input" min={100} step={100} required value={showForm.economyPricePaise}
                      onChange={(e) => setShowForm({ ...showForm, economyPricePaise: e.target.value })} />
                  </label>
                </div>
                <button type="submit" className="btn btn--primary btn--sm" disabled={busy || concerts.length === 0 || venues.length === 0}>
                  Create show &amp; seats
                </button>
              </form>

              <div className="panel">
                <h3 className="panel__subtitle">All shows ({shows.length})</h3>
                <div className="table-scroll">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Concert / Show</th>
                        <th>Date / Venue</th>
                        <th>Status</th>
                        <th>Avail</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shows.map((sh) => (
                        <tr key={sh.id} className={sh.id === selectedInvShowId ? 'row-selected' : ''}>
                          <td>
                            <strong>{sh.eventTitle}</strong>
                            <div><small className="muted">{sh.label || sh.id}</small></div>
                          </td>
                          <td>
                            <div>{formatShowDateTime(sh.startsAt)}</div>
                            <small className="muted">{sh.venueName}, {sh.venueCity}</small>
                          </td>
                          <td><Badge tone={statusTone(sh.status)}>{sh.status}</Badge></td>
                          <td>{sh.available}/{sh.total}</td>
                          <td>
                            <div className="action-row">
                              <button type="button" className="btn btn--secondary btn--sm"
                                onClick={() => setSelectedInvShowId(sh.id)}>
                                Manage
                              </button>
                              {sh.status !== 'ON_SALE' && sh.status !== 'ARCHIVED' ? (
                                <button type="button" className="btn btn--primary btn--sm" disabled={busy}
                                  onClick={() => requestShowStatus(sh, 'ON_SALE')}>
                                  On sale
                                </button>
                              ) : null}
                              {sh.status !== 'CANCELLED' && sh.status !== 'ARCHIVED' ? (
                                <button type="button" className="btn btn--danger btn--sm" disabled={busy}
                                  onClick={() => requestShowStatus(sh, 'CANCELLED')}>
                                  Cancel
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {inventory ? (
              <div className="panel">
                <div className="panel__header">
                  <h3 className="panel__subtitle">
                    Inventory &amp; pricing: {inventory.show.eventTitle} — {inventory.show.label || inventory.show.id}
                  </h3>
                  <span className="panel__count">
                    {inventory.counts.available} avail · {inventory.counts.held} held · {inventory.counts.sold} sold · {inventory.counts.blocked} blocked
                  </span>
                </div>

                <div className="tiers-editor">
                  {inventory.pricingTiers.map((tier) => {
                    const draft = tierDrafts[tier.id] || { name: tier.name, pricePaise: String(tier.pricePaise) };
                    return (
                      <div key={tier.id} className="tier-edit-row">
                        <span className="muted">Rows {tier.rowStart}–{tier.rowEnd}</span>
                        <input className="field-input" value={draft.name}
                          aria-label={`Tier name ${tier.key}`}
                          onChange={(e) => setTierDrafts({
                            ...tierDrafts,
                            [tier.id]: { ...draft, name: e.target.value },
                          })} />
                        <input type="number" className="field-input" min={1} value={draft.pricePaise}
                          aria-label={`Tier price paise ${tier.key}`}
                          onChange={(e) => setTierDrafts({
                            ...tierDrafts,
                            [tier.id]: { ...draft, pricePaise: e.target.value },
                          })} />
                        <span className="muted">{formatPaise(Number(draft.pricePaise) || 0)}</span>
                        <button type="button" className="btn btn--secondary btn--sm" disabled={busy}
                          onClick={() => handleSaveTier(tier.id)}>
                          Save tier
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="inv-toolbar">
                  <span>Selected: {invSelectedSeats.length} seat(s)</span>
                  <button type="button" className="btn btn--secondary btn--sm"
                    disabled={busy || invSelectedSeats.length === 0}
                    onClick={() => handleSeatBatch('BLOCK')}>
                    Block
                  </button>
                  <button type="button" className="btn btn--secondary btn--sm"
                    disabled={busy || invSelectedSeats.length === 0}
                    onClick={() => handleSeatBatch('UNBLOCK')}>
                    Unblock
                  </button>
                  <select className="field-input" value={invTargetTierId}
                    onChange={(e) => setInvTargetTierId(e.target.value)}>
                    {inventory.pricingTiers.map((t) => (
                      <option key={t.id} value={t.id}>{t.name} ({formatPaise(t.pricePaise)})</option>
                    ))}
                  </select>
                  <button type="button" className="btn btn--primary btn--sm"
                    disabled={busy || invSelectedSeats.length === 0 || !invTargetTierId}
                    onClick={() => handleSeatBatch('SET_TIER')}>
                    Move to tier
                  </button>
                  {invSelectedSeats.length > 0 ? (
                    <button type="button" className="btn btn--ghost btn--sm" onClick={() => setInvSelectedSeats([])}>
                      Clear
                    </button>
                  ) : null}
                </div>

                <div className="inv-seat-grid">
                  {inventory.seats.map((seat) => {
                    const selected = invSelectedSeats.includes(seat.id);
                    return (
                      <button
                        key={seat.id}
                        type="button"
                        className={`inv-seat inv-seat--${seat.status.toLowerCase()} ${selected ? 'inv-seat--selected' : ''}`}
                        title={`${seat.id} · ${seat.tierName} · ${formatPaise(seat.pricePaise)} · ${seat.status}`}
                        onClick={() => toggleInvSeat(seat.id)}
                      >
                        {seat.id}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        {tab === 'bookings' ? (
          <div className="panel">
            <div className="bookings-filters">
              <input
                type="search"
                className="field-input"
                aria-label="Search bookings"
                placeholder="Search booking ref, ticket code, customer name or email…"
                value={bookingFilters.q}
                onChange={(e) => setBookingFilters({ ...bookingFilters, q: e.target.value, page: 1 })}
              />
              <select
                className="field-input"
                aria-label="Filter bookings by show"
                value={bookingFilters.showId}
                onChange={(e) => setBookingFilters({ ...bookingFilters, showId: e.target.value, page: 1 })}
              >
                <option value="">All shows</option>
                {shows.map((sh) => (
                  <option key={sh.id} value={sh.id}>{sh.eventTitle} — {sh.label || sh.venueCity}</option>
                ))}
              </select>
              <select
                className="field-input"
                aria-label="Filter bookings by status"
                value={bookingFilters.status}
                onChange={(e) => setBookingFilters({ ...bookingFilters, status: e.target.value, page: 1 })}
              >
                <option value="PAID">Paid</option>
                <option value="ALL">All statuses</option>
                <option value="ACTIVE">Active holds</option>
                <option value="RELEASED">Cancelled holds</option>
                <option value="EXPIRED">Expired holds</option>
              </select>
            </div>

            <div className="table-scroll">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Booking Ref</th>
                    <th>Customer</th>
                    <th>Concert / Show</th>
                    <th>Seats &amp; Tickets</th>
                    <th>Amount</th>
                    <th>Status</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {bookingsData.items.length === 0 ? (
                    <tr><td colSpan={7} className="muted">No matching records found.</td></tr>
                  ) : bookingsData.items.map((item) => (
                    <tr key={item.holdId}>
                      <td className="mono">{item.bookingReference || item.holdId}</td>
                      <td>
                        <div>{item.customerName}</div>
                        <small className="muted">{item.customerEmail || (item.customerArchived ? 'Archived owner' : '—')}</small>
                      </td>
                      <td>
                        <div>{item.eventTitle}</div>
                        <small className="muted">{item.showLabel || item.venueCity}</small>
                      </td>
                      <td>
                        <div>{(item.seatIds || []).join(', ')}</div>
                        {item.ticketCodes?.length ? (
                          <small className="mono muted">{item.ticketCodes.join(', ')}</small>
                        ) : null}
                      </td>
                      <td>{formatPaise(item.totalPaise)}</td>
                      <td><Badge tone={statusTone(item.status)}>{item.status}</Badge></td>
                      <td><small>{formatShowDateTime(item.createdAt)}</small></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pagination-row">
              <span className="muted">
                Page {bookingsData.page} of {bookingsData.totalPages} ({bookingsData.total} records)
              </span>
              <div className="panel__actions">
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={bookingsData.page <= 1}
                  onClick={() => setBookingFilters({ ...bookingFilters, page: bookingFilters.page - 1 })}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={bookingsData.page >= bookingsData.totalPages}
                  onClick={() => setBookingFilters({ ...bookingFilters, page: bookingFilters.page + 1 })}
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel={confirmState?.confirmLabel || 'Confirm'}
        danger={Boolean(confirmState?.danger)}
        busy={busy}
        onConfirm={() => confirmState?.onConfirm?.()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
}
