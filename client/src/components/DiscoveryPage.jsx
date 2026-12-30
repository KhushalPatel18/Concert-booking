import { useCallback, useEffect, useState } from 'react';
import { fetchConcerts } from '../api.js';
import { formatPriceRange, formatShowDateShort } from '../format.js';

const AVAILABILITY_META = {
  AVAILABLE: { label: 'On sale', className: 'badge--onsale' },
  LOW: { label: 'Few left', className: 'badge--low' },
  SOLD_OUT: { label: 'Sold out', className: 'badge--soldout' },
  CANCELLED: { label: 'Cancelled', className: 'badge--cancelled' },
  UNAVAILABLE: { label: 'Unavailable', className: 'badge--muted' },
};

function ConcertCard({ concert, onOpen }) {
  const statusMeta = AVAILABILITY_META[concert.availabilityLabel] || AVAILABILITY_META.UNAVAILABLE;
  const venueLabel = concert.nextVenue
    ? `${concert.nextVenue.name}, ${concert.nextVenue.city}`
    : concert.cities.join(', ') || 'Venue TBA';

  return (
    <article className="concert-card">
      <button
        type="button"
        className="concert-card__media"
        onClick={() => onOpen(concert.slug)}
        aria-label={`View ${concert.title}`}
      >
        <img src={concert.posterUrl} alt={`${concert.title} poster`} loading="lazy" />
      </button>
      <div className="concert-card__body">
        <div className="concert-card__badges">
          <span className="badge badge--genre">{concert.genre}</span>
          <span className={`badge ${statusMeta.className}`}>{statusMeta.label}</span>
          {concert.showCount > 1 ? (
            <span className="badge badge--muted">{concert.showCount} shows</span>
          ) : null}
        </div>
        <h3 className="concert-card__title">
          <button type="button" className="link-button" onClick={() => onOpen(concert.slug)}>
            {concert.title}
          </button>
        </h3>
        <p className="concert-card__artist">{concert.artist}</p>
        <dl className="concert-card__meta">
          <div>
            <dt>Venue</dt>
            <dd>{venueLabel}</dd>
          </div>
          <div>
            <dt>Next date</dt>
            <dd>{formatShowDateShort(concert.nextShowAt)}</dd>
          </div>
          <div>
            <dt>Price range</dt>
            <dd>{formatPriceRange(concert.priceRangePaise)}</dd>
          </div>
          <div>
            <dt>Seats left</dt>
            <dd>{concert.availabilityLabel === 'CANCELLED' ? '—' : concert.totalAvailable}</dd>
          </div>
        </dl>
        <button
          type="button"
          className="btn btn--primary btn--full btn--sm"
          onClick={() => onOpen(concert.slug)}
        >
          {concert.availabilityLabel === 'CANCELLED' ? 'View details' : 'Select show & seats'}
        </button>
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
  const featured = !hasFilters ? concerts.filter((c) => c.featured && c.status === 'PUBLISHED') : [];
  const upcoming = concerts;

  function clearFilters() {
    setQuery('');
    setCity('');
    setGenre('');
    setDate('');
  }

  return (
    <div className="discovery">
      <section className="discovery-hero" aria-label="Discover concerts">
        <div>
          <h2 className="discovery-hero__title">Discover live concerts</h2>
          <p className="discovery-hero__subtitle">
            Browse upcoming shows across cities, compare pricing tiers, and pick exact seats in real time.
          </p>
        </div>

        <form className="discovery-filters" onSubmit={(e) => e.preventDefault()} role="search">
          <input
            type="search"
            className="field-input discovery-filters__search"
            aria-label="Search concerts"
            placeholder="Search concert, artist, city, or venue…"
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
      </section>

      {error ? (
        <div className="toast toast--error" role="alert">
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

      {isLoading && concerts.length === 0 ? (
        <p className="grid-loading">Loading concerts…</p>
      ) : concerts.length === 0 ? (
        <div className="panel empty-state">
          <h3 className="panel__subtitle">No concerts match your filters</h3>
          <p className="panel__empty">Try clearing your search or selecting another city, genre, or date.</p>
          {hasFilters ? (
            <button type="button" className="btn btn--secondary btn--sm" onClick={clearFilters}>
              Reset filters
            </button>
          ) : null}
        </div>
      ) : (
        <>
          {featured.length > 0 ? (
            <section className="discovery-section" aria-labelledby="featured-heading">
              <div className="discovery-section__header">
                <h2 id="featured-heading" className="section-title">Featured concerts</h2>
              </div>
              <div className="concert-grid concert-grid--featured">
                {featured.map((concert) => (
                  <ConcertCard key={concert.id} concert={concert} onOpen={onOpenConcert} />
                ))}
              </div>
            </section>
          ) : null}

          <section className="discovery-section" aria-labelledby="upcoming-heading">
            <div className="discovery-section__header">
              <h2 id="upcoming-heading" className="section-title">
                {hasFilters ? `Matching concerts (${upcoming.length})` : `Upcoming concerts (${upcoming.length})`}
              </h2>
            </div>
            <div className="concert-grid">
              {upcoming.map((concert) => (
                <ConcertCard key={concert.id} concert={concert} onOpen={onOpenConcert} />
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
