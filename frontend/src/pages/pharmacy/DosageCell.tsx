import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { apiFetch, reportError } from "../../lib/api";
import type { Notice } from "../../types";

type Props = {
  medicineName: string;
  strength: string;
  /** The medicine list entry for this stock, if there is one. */
  medicineId?: number | null;
  unit: string;
  reorderLevel: number;
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  onSaved: () => void;
};

/** The medicine's dosage (strength, e.g. 500 mg). Click to enter or change it; it is kept in the medicine list. */
export default function DosageCell({ medicineName, strength, medicineId, unit, reorderLevel, setNotice, onSaved }: Props) {
  const [value, setValue] = useState<string | null>(null); // null = not editing
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const next = (value || "").trim();
    if (next === strength) {
      setValue(null);
      return;
    }
    setSaving(true);
    try {
      if (medicineId) {
        await apiFetch(`/api/pharmacy/medicines/${medicineId}`, { method: "PUT", body: JSON.stringify({ strength: next }) });
      } else {
        await apiFetch("/api/pharmacy/medicines", { method: "POST", body: JSON.stringify({ name: medicineName, strength: next, unit, reorder_level: reorderLevel }) });
      }
      setValue(null);
      setNotice({ type: "success", message: `Dosage saved for ${medicineName}.` });
      onSaved();
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number }, "Could not save the dosage.");
    } finally {
      setSaving(false);
    }
  };

  if (value === null) {
    return (
      <button type="button" onClick={() => setValue(strength)} title="Click to enter or change the dosage"
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", whiteSpace: "nowrap", fontWeight: strength ? 600 : 500, color: strength ? "#0f172a" : "#0369a1" }}>
        {strength || "+ Add"}
      </button>
    );
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} style={{ display: "flex", gap: 6, alignItems: "center", margin: 0 }}>
      <input autoFocus value={value} maxLength={50} placeholder="e.g. 500 mg" aria-label={`Dosage of ${medicineName}`} disabled={saving}
        onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setValue(null); }} style={{ width: 100, height: 32, minHeight: 32, padding: "0 8px", margin: 0 }} />
      <button type="submit" disabled={saving} style={{ cursor: "pointer" }}>{saving ? "..." : "Save"}</button>
    </form>
  );
}
