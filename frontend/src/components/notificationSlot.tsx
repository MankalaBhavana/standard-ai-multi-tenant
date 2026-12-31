import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

// A page header offers a place for the notification bell; without one the bell stays in its own top bar.
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();
const set = (el: HTMLElement | null) => {
  slot = el;
  listeners.forEach((notify) => notify());
};
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};

export function NotificationSlot() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    set(el);
    return () => { if (slot === el) set(null); };
  }, []);
  return <div className="notify-slot" ref={ref} />;
}

export const useNotificationSlot = () => useSyncExternalStore(subscribe, () => slot);
