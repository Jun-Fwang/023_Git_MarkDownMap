import { useEffect, useRef } from 'react';

/** How often the open files are looked at while the window is on screen. */
const CHECK_MS = 2000;

/**
 * Calls `check` every 2 seconds while the window is visible, and at once when the user
 * comes back to it (PRD C-21). Never during a mouse drag, and one call at a time.
 */
export function useOutsideChecks(check: () => Promise<void>) {
  const latest = useRef(check);
  useEffect(() => {
    latest.current = check;
  });
  useEffect(() => {
    let running = false;
    let buttons = 0;
    const run = async () => {
      if (running || buttons || document.visibilityState !== 'visible') return;
      running = true;
      try {
        await latest.current();
      } finally {
        running = false;
      }
    };
    const now = () => void run();
    const onPointer = (e: PointerEvent) => {
      buttons = e.buttons;
    };
    const pointerEvents = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const;
    const timer = setInterval(now, CHECK_MS);
    window.addEventListener('focus', now);
    document.addEventListener('visibilitychange', now);
    for (const type of pointerEvents) window.addEventListener(type, onPointer, true);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', now);
      document.removeEventListener('visibilitychange', now);
      for (const type of pointerEvents) window.removeEventListener(type, onPointer, true);
    };
  }, []);
}
