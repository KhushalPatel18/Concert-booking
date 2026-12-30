import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSeats } from '../api.js';

const FALLBACK_POLL_INTERVAL_MS = 10_000;

/**
 * Keeps seat availability fresh via SSE (/api/events) with a 10s fallback poll when
 * the tab is visible. Tracks server clock offset (serverTime - Date.now()), ignores
 * out-of-order responses, and cleans up EventSource connections on hide/unmount.
 */
export function useSeats(userId) {
  const [seats, setSeats] = useState([]);
  const [clockOffset, setClockOffset] = useState(0);
  const [sseConnected, setSseConnected] = useState(false);
  const [lastPollOk, setLastPollOk] = useState(true);
  const [isLoading, setIsLoading] = useState(true);

  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const abortRef = useRef(null);
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  const pollOnce = useCallback(async ({ force = false } = {}) => {
    if (inFlightRef.current) {
      if (!force) {
        return;
      }
      abortRef.current?.abort();
    }

    const controller = new AbortController();
    abortRef.current = controller;
    inFlightRef.current = true;
    const seq = ++requestSeqRef.current;
    const targetUser = userIdRef.current;

    try {
      const data = await fetchSeats(targetUser, controller.signal);
      if (seq !== requestSeqRef.current || targetUser !== userIdRef.current) {
        return;
      }

      if (typeof data.serverTime === 'number') {
        setClockOffset(data.serverTime - Date.now());
      }
      setSeats(Array.isArray(data.seats) ? data.seats : []);
      setLastPollOk(true);
      setIsLoading(false);
    } catch (err) {
      if (err.name === 'AbortError') {
        return;
      }
      if (seq === requestSeqRef.current) {
        setLastPollOk(false);
        setIsLoading(false);
      }
    } finally {
      if (seq === requestSeqRef.current) {
        inFlightRef.current = false;
      }
    }
  }, []);

  useEffect(() => {
    pollOnce({ force: true });

    let timerId = null;
    let eventSource = null;

    function connectSse() {
      if (eventSource !== null || typeof EventSource === 'undefined') {
        return;
      }
      eventSource = new EventSource('/api/events');
      eventSource.onopen = () => {
        setSseConnected(true);
      };
      eventSource.onmessage = (evt) => {
        setSseConnected(true);
        try {
          const msg = JSON.parse(evt.data);
          if (msg && msg.type === 'seats-changed') {
            pollOnce({ force: true });
          }
        } catch {
          // Ignore malformed event payloads.
        }
      };
      eventSource.onerror = () => {
        setSseConnected(false);
      };
    }

    function disconnectSse() {
      if (eventSource !== null) {
        eventSource.close();
        eventSource = null;
      }
    }

    function startFallbackPolling() {
      if (timerId !== null) {
        return;
      }
      timerId = setInterval(() => {
        if (document.visibilityState === 'visible') {
          pollOnce();
        }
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
  }, [userId, pollOnce]);

  const refetchNow = useCallback(() => pollOnce({ force: true }), [pollOnce]);

  return {
    seats,
    clockOffset,
    isLive: sseConnected && lastPollOk,
    isLoading,
    refetchNow,
  };
}
