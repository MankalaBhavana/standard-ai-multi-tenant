import type { ReactElement } from "react";

export type SnapshotIconName = "receipt" | "pill" | "flask" | "calendar" | "clock" | "stethoscope" | "cash" | "card" | "qr" | "wallet" | "bank";

const PATHS: Record<SnapshotIconName, ReactElement> = {
  receipt: (<><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></>),
  pill: (<><path d="M10.5 20.5a4.95 4.95 0 0 1-7-7l9-9a4.95 4.95 0 0 1 7 7z" /><path d="M8.5 8.5l7 7" /></>),
  flask: (<><path d="M9 3h6" /><path d="M10 3v6L4.5 18.5A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-2.5L14 9V3" /><path d="M7.5 15h9" /></>),
  calendar: (<><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>),
  clock: (<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  stethoscope: (<><path d="M6 3v6a4 4 0 0 0 8 0V3" /><path d="M10 13v2a5 5 0 0 0 10 0v-2" /><circle cx="20" cy="11" r="2" /><path d="M4 3h4M12 3h4" /></>),
  cash: (<><rect x="2.5" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /><path d="M6 9.5v.01M18 14.5v.01" /></>),
  card: (<><rect x="2.5" y="5" width="19" height="14" rx="2" /><path d="M2.5 10h19M6 15h4" /></>),
  qr: (<><rect x="3.5" y="3.5" width="7" height="7" rx="1" /><rect x="13.5" y="3.5" width="7" height="7" rx="1" /><rect x="3.5" y="13.5" width="7" height="7" rx="1" /><path d="M14 14h2v2h-2zM18 14h2.5M14 18.5h2.5M18.5 17v3.5" /></>),
  wallet: (<><path d="M3 7a2 2 0 0 1 2-2h13v4" /><path d="M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2z" /><circle cx="16.5" cy="14.5" r="1.2" /></>),
  bank: (<><path d="M3 10l9-6 9 6" /><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18" /></>),
};

/** Outline icons (24x24, currentColor) used by the dashboard Revenue Snapshot and Payment Summary cards. */
export default function SnapshotIcon({ name, size = 20 }: { name: SnapshotIconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}

/** Payment-mode label -> icon (Cash, Card, UPI, anything else gets a wallet). */
export function paymentIconFor(label: string): SnapshotIconName {
  const l = (label || "").toLowerCase();
  if (l.includes("cash")) return "cash";
  if (l.includes("card") || l.includes("pos")) return "card";
  if (l.includes("upi") || l.includes("qr") || l.includes("gpay") || l.includes("phonepe")) return "qr";
  if (l.includes("bank") || l.includes("net") || l.includes("cheque") || l.includes("neft")) return "bank";
  return "wallet";
}
