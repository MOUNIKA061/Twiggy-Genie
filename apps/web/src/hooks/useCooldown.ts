import { useCallback, useEffect, useState } from 'react';
import { RESEND_COOLDOWN_SECONDS } from '../lib/authErrors.js';

export function useCooldown(defaultSeconds: number = RESEND_COOLDOWN_SECONDS) {
  const [secondsLeft, setSecondsLeft] = useState(0);

  useEffect(() => {
    if (secondsLeft <= 0) return;

    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [secondsLeft]);

  const start = useCallback(
    (seconds: number = defaultSeconds) => {
      setSecondsLeft(seconds);
    },
    [defaultSeconds],
  );

  return {
    secondsLeft,
    isCoolingDown: secondsLeft > 0,
    start,
  };
}
