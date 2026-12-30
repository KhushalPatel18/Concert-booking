import { useCallback, useEffect, useState } from 'react';
import { fetchMetrics, fetchStats } from '../api.js';

export default function LiveStats({ showId, refreshTrigger, admin }) {
  const [isOpen, setIsOpen] = useState(false);
  const [metrics, setMetrics] = useState(null);
  const [stats, setStats] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const [m, s] = await Promise.all([admin ? fetchMetrics() : null, fetchStats(showId)]);
      setMetrics(m);
      setStats(s);
      setError(null);
    } catch (err) {
      setError(err?.message || 'Unable to load stats');
    }
  }, [admin, showId]);

  useEffect(() => {
    if (!isOpen) return undefined;
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [isOpen, refreshTrigger, load]);

  return (
    <details
      className="live-stats no-print"
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
    >
      <summary className="live-stats__summary">
        {admin ? 'Live stats & metrics' : 'Live stats'}
        {showId ? ' (this show)' : ''}
      </summary>
      {error ? <p className="live-stats__error">{error}</p> : null}
      {stats ? (
        <div className="live-stats__grid">
          <div className="live-stats__card">
            <span className="live-stats__label">Seats</span>
            <strong>
              {stats.seats.available} avail / {stats.seats.held} held / {stats.seats.sold} sold
              {stats.seats.blocked > 0 ? ` / ${stats.seats.blocked} blocked` : ''}
            </strong>
          </div>
          {metrics && <>
            <div className="live-stats__card">
              <span className="live-stats__label">Holds</span>
              <strong>
                {metrics.holds.attempts} attempts / {metrics.holds.conflicts} conflicts (409)
              </strong>
            </div>
            <div className="live-stats__card">
              <span className="live-stats__label">Expired pay (410)</span>
              <strong>{metrics.pay.expiredAttempts}</strong>
            </div>
            <div className="live-stats__card">
              <span className="live-stats__label">Hold latency (5m)</span>
              <strong>
                p50 {metrics.latencyMs.hold.p50} ms / p99 {metrics.latencyMs.hold.p99} ms
              </strong>
            </div>
            <div className="live-stats__card">
              <span className="live-stats__label">Pay latency (5m)</span>
              <strong>
                p50 {metrics.latencyMs.pay.p50} ms / p99 {metrics.latencyMs.pay.p99} ms
              </strong>
            </div>
            <div className="live-stats__card">
              <span className="live-stats__label">SSE clients / Oversell</span>
              <strong>
                {metrics.sseClients} connected / oversell: {metrics.oversell}
              </strong>
            </div>
          </>}
        </div>
      ) : (
        <p className="live-stats__loading">Loading stats...</p>
      )}
    </details>
  );
}
