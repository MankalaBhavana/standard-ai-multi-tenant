import { useEffect, useRef } from "react";

/** How often screens that show the OP queue re-read it, so a change made by another user appears by itself. */
export const QUEUE_LIVE_MS = 5000;

/** Calls `refresh` every `intervalMs` while the tab is visible, and as soon as the tab is shown or focused again. */
export function useLiveRefresh(refresh: () => void | Promise<unknown>, intervalMs = QUEUE_LIVE_MS): void {
  // Always call the latest function, so it reads the current date and selection.
  const latest = useRef(refresh);
  latest.current = refresh;

  useEffect(() => {
    let busy = false;
    const run = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        await latest.current();
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(() => void run(), intervalMs);
    const onShow = () => void run();
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onShow);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [intervalMs]);
}
