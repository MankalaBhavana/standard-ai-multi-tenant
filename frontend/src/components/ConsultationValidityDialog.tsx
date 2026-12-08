import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { Button, Modal } from "./ui";
import { apiFetch } from "../lib/api";

export type ValidityInfo = {
  applies: boolean;
  valid: boolean;
  validity_days: number;
  doctor_name: string;
  last_consultation_date: string | null;
  valid_until: string | null;
  days_left: number | null;
};

/** What the person at the desk chose in the popup. "none" = no popup was needed (no valid consultation). */
export type ValidityChoice = "free_followup" | "continue" | "cancel" | "none";

type Pending = { info: ValidityInfo; resolve: (choice: ValidityChoice) => void; continueLabel: string };

const formatDay = (iso: string | null) => {
  if (!iso) return "-";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
};

/**
 * Before an appointment is scheduled, asks the server whether the patient still holds a valid (paid) consultation
 * with the chosen doctor (the doctor's "Validity" in Doctor Scheduling). When one exists a popup appears and the
 * desk picks how to book; the fee itself is always decided by the server (fee_kind), never by this popup.
 *
 *   const { confirmValidity, validityDialog } = useConsultationValidity();
 *   const choice = await confirmValidity(patientId, doctorName, dateIso);
 *   if (choice === "cancel") return;
 *   ... body: { ..., ...(choice === "free_followup" ? { fee_kind: "free_followup" } : {}) }
 *   ... render {validityDialog}
 */
export function useConsultationValidity() {
  const [pending, setPending] = useState<Pending | null>(null);

  const confirmValidity = useCallback(async (
    patientId: string | undefined | null, doctorName: string | undefined | null, onDate?: string | null,
    options: { continueLabel?: string } = {},
  ): Promise<ValidityChoice> => {
    const patient = (patientId || "").trim();
    const doctor = (doctorName || "").trim();
    if (!patient || !doctor) return "none";
    let info: ValidityInfo;
    try {
      const query = new URLSearchParams({ patient_id: patient, doctor_name: doctor });
      if (onDate) query.set("date", onDate.slice(0, 10));
      info = await apiFetch<ValidityInfo>(`/api/op/consultation-validity?${query.toString()}`);
    } catch {
      return "none"; // never block booking because the check could not be made; the server still decides the fee
    }
    if (!info?.valid) return "none";
    return new Promise<ValidityChoice>((resolve) => {
      setPending({ info, resolve, continueLabel: options.continueLabel || "Charge the normal fee" });
    });
  }, []);

  const answer = (choice: ValidityChoice) => {
    pending?.resolve(choice);
    setPending(null);
  };

  const validityDialog: ReactNode = pending ? (
    <Modal open onClose={() => answer("cancel")} title="Consultation is still valid"
      description={`${pending.info.doctor_name} · valid for ${pending.info.validity_days} day${pending.info.validity_days === 1 ? "" : "s"}`}>
      <p style={{ margin: "0 0 8px" }}>
        This patient already has a paid consultation with {pending.info.doctor_name} on <strong>{formatDay(pending.info.last_consultation_date)}</strong>.
        It is valid until <strong>{formatDay(pending.info.valid_until)}</strong>
        {pending.info.days_left != null ? ` (${pending.info.days_left} day${pending.info.days_left === 1 ? "" : "s"} left)` : ""}.
      </p>
      <p className="muted" style={{ margin: "0 0 16px" }}>Book this visit as a free follow-up, or continue with the normal fee.</p>
      <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", flexWrap: "wrap" }}>
        <Button type="button" variant="ghost" onClick={() => answer("cancel")}>Cancel</Button>
        <Button type="button" variant="secondary" onClick={() => answer("continue")}>{pending.continueLabel}</Button>
        <Button type="button" variant="primary" onClick={() => answer("free_followup")}>Book free follow-up</Button>
      </div>
    </Modal>
  ) : null;

  return { confirmValidity, validityDialog };
}
