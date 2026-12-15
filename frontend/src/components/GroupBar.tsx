import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../lib/api";
import { PlatformApiError, platformFetch } from "../lib/platformApi";

type Hospital = { id: number; code: string; name: string };
type Props = { hospitalId?: number; hospitalName?: string; organizationName?: string };
type Pos = { x: number; y: number };

const POS_KEY = "hospai_group_bar_pos";

function readSavedPos(): Pos | null {
  try {
    const raw = sessionStorage.getItem(POS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.x === "number" && typeof parsed?.y === "number") return parsed;
  } catch {
    // ignore storage errors
  }
  return null;
}

/** Shown only while a hospital-group admin works inside one of their hospitals: switch to another hospital of
 *  the group without signing in again, return to the group console, or end the session. */
export default function GroupBar({ hospitalId, hospitalName, organizationName }: Props) {
  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [pos, setPos] = useState<Pos | null>(() => readSavedPos());
  const barRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const toConsole = () => window.location.assign("/org");

  useEffect(() => {
    let cancelled = false;
    platformFetch<{ hospitals: Hospital[] }>("/api/org/hospitals")
      .then((d) => { if (!cancelled) setHospitals(d.hospitals); })
      .catch(() => { if (!cancelled) setHospitals([]); });
    // Keep the group console session alive while you work inside a hospital, so switching never needs a new login.
    const keepAlive = window.setInterval(() => { void platformFetch("/api/org/auth/me").catch(() => undefined); }, 4 * 60 * 1000);
    return () => { cancelled = true; window.clearInterval(keepAlive); };
  }, []);

  useEffect(() => {
    const clamp = (raw: Pos): Pos => {
      const el = barRef.current;
      const w = el?.offsetWidth || 320;
      const h = el?.offsetHeight || 44;
      return {
        x: Math.max(8, Math.min(window.innerWidth - w - 8, raw.x)),
        y: Math.max(8, Math.min(window.innerHeight - h - 8, raw.y)),
      };
    };

    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const next = clamp({ x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) });
      setPos(next);
    };

    const onUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      setPos((current) => {
        if (current) {
          try { sessionStorage.setItem(POS_KEY, JSON.stringify(current)); } catch { /* ignore */ }
        }
        return current;
      });
    };

    const onResize = () => {
      setPos((current) => (current ? clamp(current) : current));
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, select, input, a")) return;
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: rect.left, origY: rect.top };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const switchTo = async (code: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await platformFetch(`/api/org/hospitals/${code}/open`, { method: "POST" });
      window.location.assign("/dashboard");
    } catch (e) {
      if (e instanceof PlatformApiError && e.status === 401) { toConsole(); return; }
      setError(e instanceof Error ? e.message : "Could not open the hospital.");
      setBusy(false);
    }
  };

  const end = () => {
    void apiFetch("/api/auth/logout", { method: "POST" }).catch(() => undefined).finally(toConsole);
  };

  const positionStyle: React.CSSProperties = pos
    ? { left: pos.x, top: pos.y }
    : { left: 12, bottom: 12 };

  return (
    <div
      ref={barRef}
      role="status"
      onPointerDown={startDrag}
      title="Drag to move panel"
      style={{
        position: "fixed",
        ...positionStyle,
        zIndex: 9999,
        background: "#0f2136",
        color: "#fff",
        padding: collapsed ? "6px 10px" : "8px 12px",
        borderRadius: 8,
        boxShadow: "0 4px 14px rgba(0,0,0,.32)",
        fontSize: "0.82rem",
        display: "flex",
        gap: 10,
        alignItems: "center",
        flexWrap: "wrap",
        maxWidth: "calc(100vw - 24px)",
        cursor: "grab",
        touchAction: "none",
        userSelect: "none",
      }}
    >
      <span aria-hidden="true" style={{ color: "#94a3b8", fontWeight: 700, letterSpacing: 1, cursor: "grab" }}>⋮⋮</span>
      {collapsed ? (
        <>
          <span style={{ fontWeight: 600 }}>{hospitalName || organizationName || "Group access"}</span>
          <button type="button" onClick={() => setCollapsed(false)} style={{ background: "transparent", color: "#fff", border: "1px solid rgba(255,255,255,.5)", borderRadius: 6, padding: "2px 8px", cursor: "pointer" }}>
            Expand
          </button>
        </>
      ) : (
        <>
          <span>{organizationName ? `${organizationName} — ` : ""}Group access · every action is logged.</span>
          <label style={{ display: "flex", gap: 6, alignItems: "center", color: "#cbd5e1", minWidth: 0, maxWidth: "100%" }}>
            Hospital
            <select aria-label="Switch hospital" value={hospitalId ?? ""} disabled={busy} style={{ padding: "3px 6px", borderRadius: 6, color: "#0f2136", background: "#fff", minWidth: 0, maxWidth: "100%" }}
              onChange={(e) => {
                const next = hospitals.find((h) => h.id === Number(e.target.value));
                if (next && next.id !== hospitalId) void switchTo(next.code);
              }}>
              {!hospitals.some((h) => h.id === hospitalId) && <option value={hospitalId ?? ""}>{hospitalName || "Current hospital"}</option>}
              {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </select>
          </label>
          <button type="button" onClick={toConsole} style={{ background: "transparent", color: "#fff", border: "1px solid #fff", borderRadius: 6, padding: "3px 8px", cursor: "pointer" }}>Group console</button>
          <button type="button" onClick={end} style={{ background: "#fff", color: "#0f2136", border: 0, borderRadius: 6, padding: "3px 8px", cursor: "pointer", fontWeight: 700 }}>End session</button>
          <button type="button" onClick={() => setCollapsed(true)} title="Minimize panel" aria-label="Minimize panel" style={{ background: "transparent", color: "#cbd5e1", border: "1px solid rgba(255,255,255,.3)", borderRadius: 6, padding: "2px 7px", cursor: "pointer" }}>—</button>
        </>
      )}
      {error && <span role="alert" style={{ color: "#fecaca" }}>{error}</span>}
    </div>
  );
}
