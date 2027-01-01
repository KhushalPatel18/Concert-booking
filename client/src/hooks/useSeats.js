import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSeats } from '../api.js';

export function useSeats(showId) {
  const [show, setShow] = useState(null);
  const [seats, setSeats] = useState([]);
  const [clockOffset, setClockOffset] = useState(0);
  const [connected, setConnected] = useState(false);
  const [isLoading, setIsLoading] = useState(Boolean(showId));
  const [error, setError] = useState(null);
  const refresh = useRef();
  const refetchNow = useCallback(() => refresh.current?.(), []);

  useEffect(() => {
    setShow(null);
    setSeats([]);
    setConnected(false);
    setError(null);
    setIsLoading(Boolean(showId));
    if (!showId) return;

    let active = true;
    let stream;
    let timer;
    let controller;
    let pending;
    let queued = false;
    let etag;
    let polling = true;
    const visible = () => active && document.visibilityState === 'visible';

    function connect() {
      if (stream || polling || !visible()) return;
      stream = new EventSource(`/api/shows/${encodeURIComponent(showId)}/events`);
      stream.onopen = () => setConnected(true);
      stream.onerror = () => setConnected(false);
      stream.onmessage = () => request();
    }

    // Coalesce notifications while a fetch is pending. A post-mutation
    // refresh must run after any earlier snapshot, even on a slow network.
    async function load() {
      do {
        queued = false;
        controller = new AbortController();
        try {
          const data = await fetchSeats(showId, controller.signal, etag);
          if (!visible() || controller.signal.aborted) continue;
          if (data) {
            etag = data.etag;
            polling = data.polling || typeof EventSource === 'undefined';
            setClockOffset(data.serverTime - Date.now());
            setShow(data.show);
            setSeats(data.seats);
          }
          connect();
          setConnected(polling || stream?.readyState === 1);
          setError(null);
          setIsLoading(false);
        } catch (err) {
          if (controller.signal.aborted || !visible()) continue;
          setConnected(false);
          setError(err.message || 'Failed to load seat map.');
          setIsLoading(false);
        }
      } while (queued && visible());
    }

    function request() {
      if (!visible()) return;
      clearTimeout(timer);
      if (pending) {
        queued = true;
        return pending;
      }
      pending = load().finally(() => {
        pending = null;
        if (visible()) timer = setTimeout(request, polling ? 4000 : 10000);
      });
      return pending;
    }

    function pause() {
      clearTimeout(timer);
      controller?.abort();
      stream?.close();
      stream = null;
    }
    function visibility() {
      if (visible()) request();
      else pause();
    }

    refresh.current = request;
    request();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', request);
    return () => {
      active = false;
      refresh.current = null;
      pause();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', request);
    };
  }, [showId]);

  return { show, seats, clockOffset, isLive: connected, isLoading, error, refetchNow };
}
