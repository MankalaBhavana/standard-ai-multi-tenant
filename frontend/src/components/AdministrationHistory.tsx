import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "../lib/api";
import { formatDateTimeIST } from "../lib/format";
import { useLiveRefresh } from "../lib/useLiveRefresh";

type Dose = {
  id: number;
  medicine_name: string;
  dose?: string | null;
  route?: string | null;
  status: string;
  scheduled_time?: string | null;
  administered_at?: string | null;
  administered_by?: string | null;
  notes?: string | null;
};

const LABELS: Record<string, string> = {
  given: "Given", held: "Held", refused: "Refused", missed: "Missed", discontinued: "Discontinued", returned: "Returned to pharmacy",
};

/** Every dose of a stay that is no longer waiting: what happened to it, when, by whom and why. */
export default function AdministrationHistory({ patientId, admissionId, version }: {
  patientId: string;
  admissionId: number;
  /** Change it to re-read at once, e.g. after a dose was just recorded. */
  version?: unknown;
}) {
  const [loaded, setLoaded] = useState<{ admissionId: number; doses: Dose[] }>({ admissionId: 0, doses: [] });
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ emar?: Dose[] }>(
        `/api/patients/${encodeURIComponent(patientId)}/emar?admission_id=${admissionId}`, { background: true });
      const doses = (res.emar || []).filter((d) => d.status !== "pending")
        // newest first; a discontinued or returned dose has no time of its own, so its due time places it
        .sort((a, b) => String(b.administered_at || b.scheduled_time || "").localeCompare(String(a.administered_at || a.scheduled_time || "")));
      setLoaded({ admissionId, doses });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [patientId, admissionId]);

  useEffect(() => { void load(); }, [load, version]);
  useLiveRefresh(load);

  const doses = loaded.admissionId === admissionId ? loaded.doses : [];
  const cell = { padding: "6px 8px", verticalAlign: "top" as const };
  return (
    <section aria-label="Medication administration history" style={{ borderTop: "1px solid #f1f5f9", padding: "12px 0" }}>
      <strong style={{ fontSize: 12, fontWeight: 800, color: "#0f172a", textTransform: "uppercase" }}>Medication administration history ({doses.length})</strong>
      {failed && <p style={{ color: "#b91c1c", fontSize: 13 }}>Could not load the administration history. It will be tried again.</p>}
      {!failed && doses.length === 0 && <p style={{ color: "#94a3b8", fontSize: 13 }}>No doses recorded yet.</p>}
      {doses.length > 0 && (
        <div style={{ overflowX: "auto", maxHeight: 320, overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, color: "#0f172a" }}>
            <thead>
              <tr style={{ textAlign: "left", color: "#475569" }}>
                {["Medicine", "Outcome", "Due", "Recorded", "By", "Reason / note"].map((h) => <th key={h} style={cell}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {doses.map((d) => (
                <tr key={d.id} style={{ borderTop: "1px solid #f1f5f9" }}>
                  <td style={cell}>{[d.medicine_name, d.dose, d.route].filter(Boolean).join(" · ")}</td>
                  <td style={cell}>{LABELS[d.status] || d.status}</td>
                  <td style={cell}>{formatDateTimeIST(d.scheduled_time)}</td>
                  <td style={cell}>{d.administered_at ? formatDateTimeIST(d.administered_at) : "-"}</td>
                  <td style={cell}>{d.administered_by || "-"}</td>
                  <td style={cell}>{d.notes || "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
