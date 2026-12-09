import { useCallback, useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Alert, Button, Checkbox, ConfirmDialog, Modal } from "./ui";
import { apiFetch } from "../lib/api";
import { copyText } from "../lib/copyText";
import type { Notice } from "../types";

type PortalStatus = {
  status: "not_activated" | "pending" | "active" | "revoked";
  pending: { id: number; purpose: string; expires_at: string } | null;
  patient_login_id: string | null;
  linked_at: string | null;
  revoked_at: string | null;
  can_revoke: boolean;
};
type QrCode = { qr_data_uri: string; expires_at: string; token_id: number; purpose: "activation" | "password_reset" };

const STATUS_TEXT: Record<PortalStatus["status"], string> = {
  not_activated: "Not activated",
  pending: "Waiting for patient to scan",
  active: "Active",
  revoked: "Access revoked",
};

function useCountdown(expiresAt?: string) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!expiresAt) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);
  // Derived at render time (not stored), so a fresh code never starts from a stale 0.
  return expiresAt ? Math.max(0, Math.round((Date.parse(expiresAt) - Date.now()) / 1000)) : 0;
}

/** Hospital staff controls for one patient's portal access: activate (QR), reset password (QR), revoke. */
export default function PatientPortalAccess({ patientId, canWrite, setNotice }: { patientId: string; canWrite: boolean; setNotice: Dispatch<SetStateAction<Notice | null>> }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<PortalStatus | null>(null);
  const [qr, setQr] = useState<QrCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identityChecked, setIdentityChecked] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const secondsLeft = useCountdown(qr?.expires_at);
  const base = `/api/patients/${encodeURIComponent(patientId)}/portal`;

  const load = useCallback(async () => {
    try {
      setStatus(await apiFetch<PortalStatus>(base));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to read portal status.");
    }
  }, [base]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  // While a QR is on screen, poll so the panel flips to "Active" as soon as the patient finishes.
  useEffect(() => {
    if (!open || !qr) return;
    const id = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(id);
  }, [open, qr, load]);

  useEffect(() => {
    if (status?.status === "active" && qr?.purpose === "activation") {
      setQr(null);
      setNotice({ type: "success", message: "Patient portal activated." });
    }
  }, [status, qr, setNotice]);

  useEffect(() => {
    if (qr && secondsLeft === 0) setQr(null);  // expired: it can no longer be used, so stop showing it
  }, [qr, secondsLeft]);

  const close = () => {
    setOpen(false);
    setQr(null);
    setIdentityChecked(false);
    setError(null);
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  };

  const activate = () => run(async () => {
    setQr(await apiFetch<QrCode>(`${base}/activation`, { method: "POST" }));
    await load();
  });
  const reset = () => run(async () => {
    setQr(await apiFetch<QrCode>(`${base}/password-reset`, { method: "POST", body: JSON.stringify({ identity_verified: identityChecked }) }));
    setIdentityChecked(false);
  });
  const revokeCode = () => run(async () => {
    if (!qr) return;
    await apiFetch(`${base}/activation/${qr.token_id}`, { method: "DELETE" });
    setQr(null);
    await load();
  });
  const revokeAccess = () => run(async () => {
    await apiFetch(`${base}/revoke`, { method: "POST" });
    setConfirmRevoke(false);
    setQr(null);
    setNotice({ type: "success", message: "Patient portal access revoked." });
    await load();
  });

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const ss = String(secondsLeft % 60).padStart(2, "0");

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} title="Let this patient sign in to the Patient Portal">
        Activate Patient Portal
      </Button>
      <Modal open={open} onClose={close} title="Patient Portal access" description={`Patient ${patientId}`} className="pp-staff-modal">
        {error && <Alert variant="error">{error}</Alert>}
        {!status && !error && <p className="muted">Loading…</p>}
        {status && (
          <div className="pp-staff">
            <div className="pp-staff-status">
              <span className={`pp-chip pp-${status.status}`}>{STATUS_TEXT[status.status]}</span>
              {status.patient_login_id && (
                <span>Login ID: <strong className="pp-mono">{status.patient_login_id}</strong>{" "}
                  <Button size="sm" variant="ghost" onClick={async () => setNotice(await copyText(status.patient_login_id || "")
                    ? { type: "success", message: "Patient ID copied" } : { type: "warning", message: "Couldn't copy automatically. Please select the ID and copy it." })}>Copy</Button></span>
              )}
            </div>

            {qr ? (
              <div className="pp-qr-box">
                <img src={qr.qr_data_uri} alt="Single-use QR code" className="pp-qr" />
                <p className="pp-qr-title">{qr.purpose === "activation" ? "Ask the patient to scan this QR code with their phone camera." : "Ask the patient to scan this QR code to choose a new password."}</p>
                <p className="muted">Expires in <strong>{mm}:{ss}</strong>. Works once. Do not photograph or share it.</p>
                <div className="pp-actions">
                  <Button variant="ghost" onClick={() => void (qr.purpose === "activation" ? activate() : reset())} disabled={busy}>New code</Button>
                  {qr.purpose === "activation" && <Button variant="ghost" onClick={() => void revokeCode()} disabled={busy}>Cancel this code</Button>}
                </div>
              </div>
            ) : (
              <>
                {(status.status === "not_activated" || status.status === "pending") && (
                  <div className="pp-actions">
                    <Button variant="primary" onClick={() => void activate()} disabled={busy || !canWrite} title={!canWrite ? "Requires patient write access." : ""}>
                      {busy ? "Generating…" : "Generate activation QR code"}
                    </Button>
                  </div>
                )}
                {status.status === "revoked" && (
                  <>
                    <p className="muted">Access was revoked{status.revoked_at ? ` on ${new Date(status.revoked_at).toLocaleDateString()}` : ""}. It is only restored by a Hospital Super Admin issuing a new code, and the patient scanning it.</p>
                    {status.can_revoke && <div className="pp-actions"><Button variant="primary" onClick={() => void activate()} disabled={busy}>Re-activate with new QR code</Button></div>}
                  </>
                )}
                {status.status === "active" && (
                  <div className="pp-reset">
                    <h4>Forgot password?</h4>
                    <p className="muted">Verify the patient's identity using the hospital's usual process, then generate a single-use reset QR. You will never see or set their password.</p>
                    <label className="pp-check"><Checkbox checked={identityChecked} onChange={(e) => setIdentityChecked(e.target.checked)} /> I have verified this patient's identity</label>
                    <div className="pp-actions">
                      <Button variant="secondary" onClick={() => void reset()} disabled={busy || !canWrite || !identityChecked}>Generate password-reset QR</Button>
                      {status.can_revoke && <Button variant="destructive" onClick={() => setConfirmRevoke(true)} disabled={busy}>Revoke portal access</Button>}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </Modal>
      <ConfirmDialog
        open={confirmRevoke}
        onClose={() => setConfirmRevoke(false)}
        onConfirm={() => void revokeAccess()}
        title="Revoke patient portal access?"
        description="The patient loses access to this hospital's records immediately. They stay revoked until a Hospital Super Admin deliberately re-activates them."
        confirmLabel="Revoke access"
      />
    </>
  );
}
