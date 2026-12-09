import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSeats } from '../api.js';

const POLL_INTERVAL_MS = 2000;

/**
 * Polls GET /api/seats every 2s while the tab is visible, tracks the server clock offset
 * (serverTime - Date.now()), ignores out-of-order responses, and prevents overlapping polls.
 */
export function useSeats(userId) {
  const [seats, setSeats] = useState([]);
  const [clockOffset, setClockOffset] = useState(0);
  const [isLive, setIsLive] = useState(true);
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
      // Abort an older poll when user switches or an explicit immediate refresh is requested.
      abortRef.current?.abort();
    }

    const controller = new AbortController();
    abortRef.current = controller;
    inFlightRef.current = true;
    const seq = ++requestSeqRef.current;
    const targetUser = userIdRef.current;

    try {
      const data = await fetchSeats(targetUser, controller.signal);
      // Ignore stale or out-of-order responses (or responses for a previous user).
      if (seq !== requestSeqRef.current || targetUser !== userIdRef.current) {
        return;
      }

      if (typeof data.serverTime === 'number') {
        // Positive offset means server clock is ahead of client clock.
        setClockOffset(data.serverTime - Date.now());
      }
      setSeats(Array.isArray(data.seats) ? data.seats : []);
      setIsLive(true);
      setIsLoading(false);
    } catch (err) {
      if (err.name === 'AbortError') {
        return;
      }
      if (seq === requestSeqRef.current) {
        setIsLive(false);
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

    function startPolling() {
      if (timerId !== null) {
        return;
      }
      timerId = setInterval(() => {
        if (document.visibilityState === 'visible') {
          pollOnce();
        }
      }, POLL_INTERVAL_MS);
    }

    function stopPolling() {
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        pollOnce({ force: true });
        startPolling();
      } else {
        stopPolling();
      }
    }

    if (document.visibilityState === 'visible') {
      startPolling();
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      abortRef.current?.abort();
      inFlightRef.current = false;
    };
  }, [userId, pollOnce]);

  const refetchNow = useCallback(() => pollOnce({ force: true }), [pollOnce]);

  return {
    seats,
    clockOffset,
    isLive,
    isLoading,
    refetchNow,
  };
}
