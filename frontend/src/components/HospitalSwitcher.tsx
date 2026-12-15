import type { HospitalMembership } from "../types";

type Props = {
  memberships: HospitalMembership[];
  currentHospitalId?: number;
  onSwitch: (hospitalId: number) => void;
};

/** Sidebar control for accounts that belong to several hospitals; renders nothing for everyone else. */
export default function HospitalSwitcher({ memberships, currentHospitalId, onSwitch }: Props) {
  if (memberships.length < 2) return null;
  return (
    <label style={{ display: "block", width: "100%", marginBottom: "8px", color: "#94a3b8", fontSize: "0.75rem", fontWeight: 600 }}>
      Hospital
      <select
        aria-label="Switch hospital"
        value={currentHospitalId ?? ""}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (next && next !== currentHospitalId) onSwitch(next);
        }}
        style={{ width: "100%", marginTop: "4px", padding: "6px 8px", borderRadius: 6, background: "rgba(255,255,255,0.08)", color: "#e2e8f0", border: "1px solid rgba(255,255,255,0.15)" }}
      >
        {memberships.map((m) => (
          <option key={m.hospital_id} value={m.hospital_id} style={{ color: "#0f172a" }}>
            {m.hospital_name}
          </option>
        ))}
      </select>
    </label>
  );
}
