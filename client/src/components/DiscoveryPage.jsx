import { useCallback, useEffect, useState } from 'react';
import { fetchConcerts } from '../api.js';
import { formatPaiseWhole, formatShowDateShort } from '../format.js';
import { Badge, EmptyState, SkeletonGrid } from './ui.jsx';

const AVAILABILITY_META = {
  AVAILABLE: { label: 'On sale', tone: 'success' },
  LOW: { label: 'Few left', tone: 'warning' },
  SOLD_OUT: { label: 'Sold out', tone: 'danger' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
  UNAVAILABLE: { label: 'Unavailable', tone: 'neutral' },
};

function ConcertCard({ concert, onOpen }) {
  const statusMeta = AVAILABILITY_META[concert.availabilityLabel] || AVAILABILITY_META.UNAVAILABLE;
  const venueLabel = concert.nextVenue
    ? `${concert.nextVenue.name}, ${concert.nextVenue.city}`
    : concert.cities.join(', ') || 'Venue TBA';
  const startPrice = concert.priceRangePaise?.min;

  return (
    <article className="concert-card">
      <button
        type="button"
        className="concert-card__media"
        onClick={() => onOpen(concert.slug)}
        aria-label={`View ${concert.title}`}
      >
        <img src={concert.posterUrl} alt={`${concert.title} poster`} width="960" height="540" loading="lazy" />
      </button>

      <div className="concert-card__body">
        <div className="concert-card__badges">
          <Badge tone="neutral">{concert.genre}</Badge>
          <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
          {concert.showCount > 1 ? <Badge tone="info">{concert.showCount} shows</Badge> : null}
        </div>

        <h3 className="concert-card__title">
          <button type="button" onClick={() => onOpen(concert.slug)}>
            {concert.title}
          </button>
        </h3>
        <p className="concert-card__artist">{concert.artist}</p>

        <dl className="concert-card__info">
          <div>
            <dt>Venue</dt>
            <dd>{venueLabel}</dd>
          </div>
          <div>
            <dt>Date</dt>
            <dd>{formatShowDateShort(concert.nextShowAt)}</dd>
          </div>
        </dl>

        <div className="concert-card__footer">
          <span className="concert-card__price">
            {startPrice != null ? (
              <>From <strong>{formatPaiseWhole(startPrice)}</strong></>
            ) : (
              'Pricing TBA'
            )}
          </span>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => onOpen(concert.slug)}
          >
            {concert.availabilityLabel === 'CANCELLED' ? 'Details' : 'Book'}
          </button>
        </div>
      </div>
    </article>
  );
}

export default function DiscoveryPage({ onOpenConcert }) {
  const [concerts, setConcerts] = useState([]);
  const [filterOptions, setFilterOptions] = useState({ cities: [], genres: [] });
  const [query, setQuery] = useState('');
  const [city, setCity] = useState('');
  const [genre, setGenre] = useState('');
  const [date, setDate] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async (filters, signal) => {
    setIsLoading(true);
    try {
      const data = await fetchConcerts(filters, signal);
      setConcerts(Array.isArray(data.concerts) ? data.concerts : []);
      if (data.filters) {
        setFilterOptions({
          cities: Array.isArray(data.filters.cities) ? data.filters.cities : [],
          genres: Array.isArray(data.filters.genres) ? data.filters.genres : [],
        });
      }
      setError(null);
    } catch (err) {
      if (err.name === 'AbortError') return;
      setError(err?.message || 'Unable to load concerts right now.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      load({ q: query, city, genre, date }, controller.signal);
    }, query ? 180 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, city, genre, date, load]);

  const hasFilters = Boolean(query.trim() || city || genre || date);
  const heroConcert = !hasFilters
    ? concerts.find((c) => c.featured && c.status === 'PUBLISHED') || concerts[0]
    : null;

  function clearFilters() {
    setQuery('');
    setCity('');
    setGenre('');
    setDate('');
  }

  return (
    <div>
      {heroConcert ? (
        <section className="hero" aria-label="Featured concert">
          <img className="hero__img" src={heroConcert.posterUrl} alt="" width="960" height="540" />
          <div className="hero__scrim" aria-hidden="true" />
          <div className="hero__content">
            <span className="hero__eyebrow">
              Featured · {heroConcert.genre}
            </span>
            <h1 className="hero__title">{heroConcert.title}</h1>
            <div className="hero__meta">
              <span>{heroConcert.artist}</span>
              {heroConcert.nextVenue ? (
                <span>· {heroConcert.nextVenue.name}, {heroConcert.nextVenue.city}</span>
              ) : null}
              {heroConcert.nextShowAt ? (
                <span>· {formatShowDateShort(heroConcert.nextShowAt)}</span>
              ) : null}
            </div>
            <div className="hero__meta">
              {heroConcert.priceRangePaise?.min != null ? (
                <span>From {formatPaiseWhole(heroConcert.priceRangePaise.min)}</span>
              ) : null}
              {heroConcert.totalAvailable > 0 ? (
                <span>· {heroConcert.totalAvailable} seats available</span>
              ) : null}
            </div>
            <div className="hero__actions">
              <button
                type="button"
                className="btn btn--primary btn--lg"
                onClick={() => onOpenConcert(heroConcert.slug, heroConcert.shows?.[0]?.id)}
              >
                Reserve seats
              </button>
              <a href="#upcoming-events" className="btn btn--secondary btn--lg" style={{ textDecoration: 'none' }}>
                Browse all events
              </a>
            </div>
          </div>
        </section>
      ) : null}

      <form className="filter-bar" onSubmit={(e) => e.preventDefault()} role="search" aria-label="Filter concerts">
        <input
          type="search"
          className="field-input filter-bar__search"
          aria-label="Search concerts"
          placeholder="Search concert, artist, venue, or city…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          className="field-input"
          aria-label="Filter by city"
          value={city}
          onChange={(e) => setCity(e.target.value)}
        >
          <option value="">All cities</option>
          {filterOptions.cities.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select
          className="field-input"
          aria-label="Filter by genre"
          value={genre}
          onChange={(e) => setGenre(e.target.value)}
        >
          <option value="">All genres</option>
          {filterOptions.genres.map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
        </select>
        <input
          type="date"
          className="field-input"
          aria-label="Filter by date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        {hasFilters ? (
          <button type="button" className="btn btn--ghost btn--sm" onClick={clearFilters}>
            Clear
          </button>
        ) : null}
      </form>

      {error ? (
        <div className="banner banner--error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => load({ q: query, city, genre, date })}
          >
            Retry
          </button>
        </div>
      ) : null}

      <section id="upcoming-events" className="discovery-section" aria-labelledby="upcoming-heading">
        <div className="section-header">
          <h2 id="upcoming-heading" className="section-heading">
            {hasFilters ? 'Matching events' : 'Upcoming concerts'}
          </h2>
          {!isLoading ? <span className="section-count">{concerts.length} event(s)</span> : null}
        </div>

        {isLoading && concerts.length === 0 ? (
          <SkeletonGrid count={6} />
        ) : concerts.length === 0 ? (
          <EmptyState
            title="No concerts match your filters"
            message="Try adjusting your search query or selecting a different city, genre, or date."
            actionLabel={hasFilters ? 'Reset filters' : undefined}
            onAction={hasFilters ? clearFilters : undefined}
          />
        ) : (
          <div className="concert-grid">
            {concerts.map((concert) => (
              <ConcertCard key={concert.id} concert={concert} onOpen={onOpenConcert} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
