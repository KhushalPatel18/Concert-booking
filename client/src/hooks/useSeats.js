import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSeats } from '../api.js';

const FALLBACK_POLL_INTERVAL_MS = 10_000;

/**
 * Keeps show-specific seat availability fresh via show-scoped SSE
 * (/api/shows/:showId/events) with a 10s visible fallback poll.
 */
export function useSeats(showId) {
  const [show, setShow] = useState(null);
  const [seats, setSeats] = useState([]);
  const [clockOffset, setClockOffset] = useState(0);
  const [sseConnected, setSseConnected] = useState(false);
  const [lastPollOk, setLastPollOk] = useState(true);
  const [isLoading, setIsLoading] = useState(Boolean(showId));
  const [error, setError] = useState(null);

  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const abortRef = useRef(null);

  const pollOnce = useCallback(async ({ force = false } = {}) => {
    if (!showId) return;
    if (inFlightRef.current) {
      if (!force) return;
      abortRef.current?.abort();
    }

    const controller = new AbortController();
    abortRef.current = controller;
    inFlightRef.current = true;
    const seq = ++requestSeqRef.current;

    try {
      const data = await fetchSeats(showId, controller.signal);
      if (seq !== requestSeqRef.current) return;

      if (typeof data.serverTime === 'number') {
        setClockOffset(data.serverTime - Date.now());
      }
      setShow(data.show || null);
      setSeats(Array.isArray(data.seats) ? data.seats : []);
      setLastPollOk(true);
      setError(null);
      setIsLoading(false);
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (seq === requestSeqRef.current) {
        setLastPollOk(false);
        setError(err?.message || 'Failed to load seat map.');
        setIsLoading(false);
      }
    } finally {
      if (seq === requestSeqRef.current) {
        inFlightRef.current = false;
      }
    }
  }, [showId]);

  useEffect(() => {
    if (!showId) {
      setShow(null);
      setSeats([]);
      setIsLoading(false);
      setError(null);
      setSseConnected(false);
      return undefined;
    }

    setShow(null);
    setSeats([]);
    setIsLoading(true);
    setError(null);
    setSseConnected(false);
    pollOnce({ force: true });

    let timerId = null;
    let eventSource = null;

    function connectSse() {
      if (eventSource !== null || typeof EventSource === 'undefined') return;
      eventSource = new EventSource(`/api/shows/${encodeURIComponent(showId)}/events`);
      eventSource.onopen = () => setSseConnected(true);
      eventSource.onmessage = (evt) => {
        setSseConnected(true);
        try {
          const msg = JSON.parse(evt.data);
          if (msg && msg.type === 'seats-changed' && (!msg.showId || msg.showId === showId)) {
            pollOnce({ force: true });
          }
        } catch {
          // Ignore malformed event payloads.
        }
      };
      eventSource.onerror = () => setSseConnected(false);
    }

    function disconnectSse() {
      if (eventSource !== null) {
        eventSource.close();
        eventSource = null;
      }
    }

    function startFallbackPolling() {
      if (timerId !== null) return;
      timerId = setInterval(() => {
        if (document.visibilityState === 'visible') pollOnce();
      }, FALLBACK_POLL_INTERVAL_MS);
    }

    function stopFallbackPolling() {
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        pollOnce({ force: true });
        connectSse();
        startFallbackPolling();
      } else {
        disconnectSse();
        stopFallbackPolling();
      }
    }

    if (document.visibilityState === 'visible') {
      connectSse();
      startFallbackPolling();
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      disconnectSse();
      stopFallbackPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      abortRef.current?.abort();
      inFlightRef.current = false;
    };
  }, [showId, pollOnce]);

  const refetchNow = useCallback(() => pollOnce({ force: true }), [pollOnce]);

  return {
    show,
    seats,
    clockOffset,
    isLive: sseConnected && lastPollOk,
    isLoading,
    error,
    refetchNow,
  };
}
