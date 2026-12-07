import { useEffect, useState } from "react";
import { apiFetch } from "../lib/api";
import { PlatformApiError, platformFetch } from "../lib/platformApi";

type HospitalRow = { id: number; code: string; name: string; status: string; super_admin_count: number };
type Props = { hospitalId?: number; hospitalName?: string };

const MIN_REASON = 10;

/** Shown only during a platform support session: pick any hospital and jump straight into it, or end the session. */
export default function SupportBar({ hospitalId, hospitalName }: Props) {
  const [hospitals, setHospitals] = useState<HospitalRow[]>([]);
  const [target, setTarget] = useState<HospitalRow | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const backToConsole = () => window.location.assign("/platform-admin");

  useEffect(() => {
    let cancelled = false;
    const load = () => platformFetch<{ hospitals: HospitalRow[] }>("/api/platform/hospitals")
      .then((d) => { if (!cancelled) setHospitals(d.hospitals); })
      .catch(() => { if (!cancelled) setHospitals([]); });
    void load();
    // Keep the platform console session alive while you work inside a hospital, so switching never needs a new login.
    const keepAlive = window.setInterval(() => { void platformFetch("/api/platform/auth/me").catch(() => undefined); }, 4 * 60 * 1000);
    return () => { cancelled = true; window.clearInterval(keepAlive); };
  }, []);

  const openable = hospitals.filter((h) => h.status === "active" && h.super_admin_count > 0);

  const switchTo = async () => {
    if (!target || busy) return;
    const text = reason.trim();
    if (text.length < MIN_REASON) { setError(`Please write at least ${MIN_REASON} characters (${text.length} so far).`); return; }
    setBusy(true);
    setError(null);
    try {
      await platformFetch(`/api/platform/hospitals/${target.code}/support-session`, { method: "POST", body: { reason: text } });
      window.location.assign("/dashboard");
    } catch (e) {
      if (e instanceof PlatformApiError && e.status === 401) { backToConsole(); return; }
      setError(e instanceof Error ? e.message : "Could not open the hospital.");
      setBusy(false);
    }
  };

  const end = () => {
    void apiFetch("/api/auth/logout", { method: "POST" }).catch(() => undefined).finally(backToConsole);
  };

  return (
    <>
      <div role="status" style={{ position: "fixed", left: 12, bottom: 12, zIndex: 9999, background: "#7c2d12", color: "#fff", padding: "8px 12px",
        borderRadius: 8, boxShadow: "0 2px 8px rgba(0,0,0,.3)", fontSize: "0.82rem", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", maxWidth: "calc(100vw - 24px)" }}>
        <span>Platform support — every action is logged.</span>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          Hospital
          <select aria-label="Switch hospital" value={hospitalId ?? ""} style={{ padding: "3px 6px", borderRadius: 6 }}
            onChange={(e) => {
              const next = openable.find((h) => h.id === Number(e.target.value));
              if (next && next.id !== hospitalId) { setTarget(next); setReason(""); setError(null); }
            }}>
            {!openable.some((h) => h.id === hospitalId) && <option value={hospitalId ?? ""}>{hospitalName || "Current hospital"}</option>}
            {openable.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
        </label>
        <button type="button" onClick={backToConsole} style={{ background: "transparent", color: "#fff", border: "1px solid #fff", borderRadius: 6, padding: "3px 8px", cursor: "pointer" }}>Console</button>
        <button type="button" onClick={end} style={{ background: "#fff", color: "#7c2d12", border: 0, borderRadius: 6, padding: "3px 8px", cursor: "pointer", fontWeight: 700 }}>End session</button>
      </div>

      {target && (
        <div role="dialog" aria-modal="true" aria-label={`Open ${target.name}`}
          style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000, padding: "1rem" }}>
          <form onSubmit={(e) => { e.preventDefault(); void switchTo(); }}
            style={{ background: "#fff", color: "#0f172a", borderRadius: 12, padding: "1.25rem", width: "100%", maxWidth: 460, boxShadow: "0 10px 30px rgba(0,0,0,.3)" }}>
            <h3 style={{ marginTop: 0 }}>Switch to {target.name}</h3>
            <p style={{ color: "#475569" }}>You will manage all of this hospital's modules and records. The reason is kept in the audit log.</p>
            <textarea autoFocus value={reason} rows={3} placeholder="e.g. Investigating billing ticket 42"
              onChange={(e) => { setReason(e.target.value); setError(null); }}
              style={{ width: "100%", padding: 8, borderRadius: 8, border: "1px solid #cbd5e1", font: "inherit" }} />
            <div style={{ textAlign: "right", fontSize: "0.8rem", color: "#64748b" }}>{reason.trim().length}/{MIN_REASON} minimum</div>
            {error && <div role="alert" style={{ background: "#fdecec", color: "#a8263a", padding: "0.5rem 0.75rem", borderRadius: 8, margin: "0.5rem 0" }}>{error}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
              <button type="button" disabled={busy} onClick={() => setTarget(null)} style={{ padding: "6px 12px", borderRadius: 8, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" }}>Cancel</button>
              <button type="submit" disabled={busy || reason.trim().length < MIN_REASON}
                style={{ padding: "6px 12px", borderRadius: 8, border: 0, background: "#1e3a5f", color: "#fff", cursor: "pointer", opacity: busy || reason.trim().length < MIN_REASON ? 0.5 : 1 }}>
                {busy ? "Opening..." : "Open hospital"}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
