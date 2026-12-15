import { useState } from "react";
import { Button } from "./ui";
import BrandLogo from "./BrandLogo";
import type { HospitalMembership } from "../types";

type Props = {
  memberships: HospitalMembership[];
  onSelect: (hospitalId: number) => Promise<void>;
  onCancel: () => void;
};

const ROLE_LABEL: Record<string, string> = { super_admin: "Super Admin", admin: "Admin", normal: "Staff" };

/** Shown after one sign-in when the account belongs to several hospitals. */
export default function HospitalSelectView({ memberships, onSelect, onCancel }: Props) {
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const choose = async (hospitalId: number) => {
    if (busyId !== null) return;
    setBusyId(hospitalId);
    setError(null);
    try {
      await onSelect(hospitalId);
    } catch {
      setError("Could not open that hospital. Please sign in again.");
      setBusyId(null);
    }
  };

  return (
    <div className="login-shell" style={{ display: "flex", minHeight: "100vh", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <div className="login-panel-inner hospital-select-inner" style={{ maxWidth: 440, width: "100%", padding: "1.25rem" }}>
        <div className="login-brand"><BrandLogo /></div>
        <h2 className="login-title">Choose a hospital</h2>
        <p className="login-subtitle">Your account has access to more than one hospital.</p>
        <div role="list" style={{ display: "grid", gap: "0.6rem", margin: "1rem 0" }}>
          {memberships.map((m) => (
            <button
              key={m.hospital_id}
              type="button"
              role="listitem"
              className="hospital-choice"
              disabled={busyId !== null}
              onClick={() => void choose(m.hospital_id)}
              style={{ textAlign: "left", padding: "0.75rem 1rem", borderRadius: 8, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" }}
            >
              <strong>{m.hospital_name}</strong>
              <span style={{ display: "block", fontSize: "0.82rem", color: "#64748b" }}>
                {ROLE_LABEL[m.user_type] || m.user_type}{m.job_role ? ` · ${m.job_role}` : ""}
                {busyId === m.hospital_id ? " · opening…" : ""}
              </span>
            </button>
          ))}
        </div>
        {error && <div className="login-error" role="alert">{error}</div>}
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busyId !== null}>Use a different account</Button>
      </div>
    </div>
  );
}
