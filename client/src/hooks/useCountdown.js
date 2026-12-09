import { useEffect, useRef, useState } from 'react';

function formatMmSs(remainingMs) {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Live countdown display driven by server-adjusted clock (Date.now() + clockOffset).
 * Fires onExpire once per holdId/expiresAt when remainingMs reaches 0.
 */
export function useCountdown(holdId, expiresAt, clockOffset, onExpire) {
  const computeRemaining = () => {
    if (!expiresAt) return 0;
    return Math.max(0, expiresAt - (Date.now() + clockOffset));
  };

  const [remainingMs, setRemainingMs] = useState(computeRemaining);
  const firedForRef = useRef(null);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    if (!holdId || !expiresAt) {
      setRemainingMs(0);
      firedForRef.current = null;
      return undefined;
    }

    function tick() {
      const nextRemaining = Math.max(0, expiresAt - (Date.now() + clockOffset));
      setRemainingMs(nextRemaining);
      if (nextRemaining <= 0 && firedForRef.current !== holdId) {
        firedForRef.current = holdId;
        onExpireRef.current?.(holdId);
      }
    }

    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [holdId, expiresAt, clockOffset]);

  return {
    remainingMs,
    formatted: formatMmSs(remainingMs),
    isUrgent: Boolean(expiresAt && remainingMs > 0 && remainingMs < 30_000),
    isExpired: Boolean(expiresAt && remainingMs <= 0),
  };
}
