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
  last_visit_date?: string | null;
  days_since_last_visit?: number | null;
  last_visit_doctor?: string | null;
  review_used?: boolean;
  review_used_date?: string | null;
};

/** What the person at the desk chose in the popup. "none" = no popup was needed (no valid consultation). */
export type ValidityChoice = "free_followup" | "continue" | "cancel" | "none";

type Pending = { info: ValidityInfo; resolve: (choice: ValidityChoice) => void; continueLabel: string };

/** "3 days ago", "yesterday", "earlier today" */
const daysAgo = (n: number) => (n <= 0 ? "earlier today" : n === 1 ? "yesterday (1 day ago)" : `${n} days ago`);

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
 *   (optional) announceReturning(patientId, doctorName, dateIso) + {noticeDialog}: info popup when a doctor is picked
 *   if (choice === "cancel") return;
 *   ... body: { ..., ...(choice === "free_followup" ? { fee_kind: "free_followup" } : {}) }
 *   ... render {validityDialog}
 */
export function useConsultationValidity() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<ValidityInfo | null>(null);

  /** Info-only popup shown as soon as a doctor is picked: tells the desk the patient is returning and how long ago. */
  const announceReturning = useCallback(async (patientId: string | undefined | null, doctorName: string | undefined | null, onDate?: string | null): Promise<ValidityInfo | null> => {
    const patient = (patientId || "").trim();
    const doctor = (doctorName || "").trim();
    if (!patient || !doctor) return null;
    try {
      const query = new URLSearchParams({ patient_id: patient, doctor_name: doctor });
      if (onDate) query.set("date", onDate.slice(0, 10));
      const info = await apiFetch<ValidityInfo>(`/api/op/consultation-validity?${query.toString()}`);
      if (info?.last_visit_date != null && info.days_since_last_visit != null) setNotice(info);
      return info ?? null;
    } catch {
      return null; // informational only
    }
  }, []);

  const confirmValidity = useCallback(async (
    patientId: string | undefined | null, doctorName: string | undefined | null, onDate?: string | null,
    options: { continueLabel?: string; skipReturningNotice?: boolean } = {},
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
    const returning = !options.skipReturningNotice && info?.last_visit_date != null && info.days_since_last_visit != null;
    if (!info?.valid && !returning) return "none";
    return new Promise<ValidityChoice>((resolve) => {
      setPending({ info, resolve, continueLabel: options.continueLabel || "Charge the normal fee" });
    });
  }, []);

  const answer = (choice: ValidityChoice) => {
    pending?.resolve(choice);
    setPending(null);
  };

  const noticeDialog: ReactNode = notice ? (
    <Modal open onClose={() => setNotice(null)} title="Returning patient"
      description={`Last visit ${daysAgo(notice.days_since_last_visit ?? 0)}`}>
      <p style={{ margin: "0 0 8px" }}>
        This patient last visited <strong>{daysAgo(notice.days_since_last_visit ?? 0)}</strong> on{" "}
        <strong>{formatDay(notice.last_visit_date ?? null)}</strong>
        {notice.last_visit_doctor ? <> with {notice.last_visit_doctor}</> : null}.
      </p>
      {notice.valid && notice.review_used ? (
        <p style={{ margin: "0 0 8px", color: "#b45309", fontWeight: 600 }}>
          The review fee was already used{notice.review_used_date ? ` on ${formatDay(notice.review_used_date)}` : ""} within the validity period.
          The full consultation fee will be charged.
        </p>
      ) : notice.valid ? (
        <p className="muted" style={{ margin: "0 0 8px" }}>
          Consultation with {notice.doctor_name} is still valid until <strong>{formatDay(notice.valid_until)}</strong>
          {notice.days_left != null ? ` (${notice.days_left} day${notice.days_left === 1 ? "" : "s"} left)` : ""}.
        </p>
      ) : null}
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
        <Button type="button" variant="primary" autoFocus onClick={() => setNotice(null)}>OK</Button>
      </div>
    </Modal>
  ) : null;

  const lastVisit = pending && pending.info.last_visit_date != null && pending.info.days_since_last_visit != null ? (
    <p style={{ margin: "0 0 8px" }}>
      Returning patient: last visited <strong>{daysAgo(pending.info.days_since_last_visit)}</strong> on{" "}
      <strong>{formatDay(pending.info.last_visit_date)}</strong>
      {pending.info.last_visit_doctor ? <> with {pending.info.last_visit_doctor}</> : null}.
    </p>
  ) : null;

  const validityDialog: ReactNode = pending && !pending.info.valid ? (
    <Modal open onClose={() => answer("cancel")} title="Returning patient"
      description={`Last visit ${daysAgo(pending.info.days_since_last_visit ?? 0)}`}>
      {lastVisit}
      <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", flexWrap: "wrap", marginTop: 16 }}>
        <Button type="button" variant="ghost" onClick={() => answer("cancel")}>Cancel</Button>
        <Button type="button" variant="primary" autoFocus onClick={() => answer("continue")}>Continue booking</Button>
      </div>
    </Modal>
  ) : pending ? (
    <Modal open onClose={() => answer("cancel")} title="Consultation is still valid"
      description={`${pending.info.doctor_name} · valid for ${pending.info.validity_days} day${pending.info.validity_days === 1 ? "" : "s"}`}>
      {lastVisit}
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

  return { confirmValidity, validityDialog, announceReturning, noticeDialog };
}
