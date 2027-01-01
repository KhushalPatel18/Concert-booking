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
      setError(err?.message || 'Unable to load stats.');
    }
  }, [admin, showId]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let active = true;
    let timer;
    const tick = async () => {
      if (document.visibilityState === 'visible') await load();
      if (active) timer = setTimeout(tick, 5000);
    };
    tick();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isOpen, refreshTrigger, load]);

  return (
    <details
      className="live-stats no-print"
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
    >
      <summary className="live-stats__summary">
        {admin ? 'Live diagnostics & metrics' : 'Live availability stats'}
        {showId ? ' · this show' : ''}
      </summary>
      {error ? <p className="muted" style={{ marginTop: 10 }}>{error}</p> : null}
      {stats ? (
        <div className="live-stats__grid">
          <div className="live-stats__card">
            <span className="live-stats__label">Seats</span>
            <strong>
              {stats.seats.available} avail / {stats.seats.held} held / {stats.seats.sold} sold
              {stats.seats.blocked > 0 ? ` / ${stats.seats.blocked} blocked` : ''}
            </strong>
          </div>
          {metrics ? (
            <>
              <div className="live-stats__card">
                <span className="live-stats__label">Holds</span>
                <strong>{metrics.holds.attempts} attempts / {metrics.holds.conflicts} conflicts</strong>
              </div>
              <div className="live-stats__card">
                <span className="live-stats__label">Expired pay (410)</span>
                <strong>{metrics.pay.expiredAttempts}</strong>
              </div>
              <div className="live-stats__card">
                <span className="live-stats__label">Hold latency (5m)</span>
                <strong>p50 {metrics.latencyMs.hold.p50} ms / p99 {metrics.latencyMs.hold.p99} ms</strong>
              </div>
              <div className="live-stats__card">
                <span className="live-stats__label">Pay latency (5m)</span>
                <strong>p50 {metrics.latencyMs.pay.p50} ms / p99 {metrics.latencyMs.pay.p99} ms</strong>
              </div>
              <div className="live-stats__card">
                <span className="live-stats__label">SSE / Oversell</span>
                <strong>{metrics.sseClients} connected / oversell: {metrics.oversell}</strong>
              </div>
            </>
          ) : null}
        </div>
      ) : (
        <p className="muted" style={{ marginTop: 10 }}>Loading stats…</p>
      )}
    </details>
  );
}
