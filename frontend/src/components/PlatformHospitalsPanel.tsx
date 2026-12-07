import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Label } from "./ui";
import { PlatformApiError, platformFetch } from "../lib/platformApi";

export type HospitalRow = {
  id: number; code: string; name: string; status: "active" | "inactive";
  user_count: number; active_user_count: number; super_admin_count: number; last_activity: string | null; disabled_reason?: string | null;
  /** Name of the hospital's own database, or "shared" while it is still on the shared one. */
  database?: string; database_error?: boolean;
  database_healthy?: boolean | null; database_size_bytes?: number | null;
  provision_status?: string; schema_version?: string | null; migration_status?: string | null; migration_error?: string | null;
  last_backup_at?: string | null; last_backup_bytes?: number | null; created_at?: string | null;
};

type Props = {
  /** Only root platform admins may open a hospital for support. */
  isRoot: boolean;
  /** Hospital currently open in a support session (shown as "Current"). */
  currentHospitalId?: number;
  /** Called when the platform session has ended (the console returns to its login). */
  onUnauthorized?: () => void;
};

const MIN_REASON = 10;
const field = (form: HTMLFormElement, name: string) => ((form.elements.namedItem(name) as HTMLInputElement | null)?.value || "").trim();
const bytes = (value?: number | null) => (value == null ? "—" : value >= 1048576 ? `${(value / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(value / 1024))} KB`);
const when = (value?: string | null) => (value ? new Date(value).toLocaleString() : "—");

/** Create hospitals, see all of them, and open one to view and manage every module. Used by the platform
 *  console and as the extra "Hospitals" module inside the hospital app during a support session. */
export default function PlatformHospitalsPanel({ isRoot, currentHospitalId, onUnauthorized }: Props) {
  const [hospitals, setHospitals] = useState<HospitalRow[]>([]);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [target, setTarget] = useState<HospitalRow | null>(null);
  const [reason, setReason] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [deleting, setDeleting] = useState<HospitalRow | null>(null);
  const [confirmCode, setConfirmCode] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const fail = useCallback((error: unknown, fallback: string) => {
    if (error instanceof PlatformApiError && error.status === 401) { onUnauthorized?.(); setMessage({ kind: "error", text: "Your platform session ended. Please sign in again." }); return; }
    setMessage({ kind: "error", text: error instanceof Error ? error.message : fallback });
  }, [onUnauthorized]);

  const load = useCallback(() => platformFetch<{ hospitals: HospitalRow[] }>("/api/platform/hospitals")
    .then((d) => setHospitals(d.hospitals)).catch((e) => fail(e, "Unable to load hospitals.")), [fail]);
  useEffect(() => { void load(); }, [load]);

  const run = async (action: () => Promise<unknown>, success: string, after?: () => Promise<unknown> | void) => {
    setMessage(null);
    try { await action(); setMessage({ kind: "ok", text: success }); await after?.(); } catch (error) { fail(error, "Request failed."); }
  };

  const createHospital = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const username = field(form, "admin_username");
    const body: Record<string, unknown> = { hospital_code: field(form, "hospital_code").toLowerCase(), name: field(form, "hospital_name") || undefined };
    if (username) {
      body.admin = { username, password: (form.elements.namedItem("admin_password") as HTMLInputElement).value,
        full_name: field(form, "admin_full_name"), email: field(form, "admin_email") };
    }
    void run(() => platformFetch("/api/platform/hospitals", { method: "POST", body }), "Hospital created.", async () => { form.reset(); await load(); });
  };

  const toggle = (h: HospitalRow) => {
    if (h.status === "active") {
      const why = window.prompt(`Disable ${h.name}? All of its sessions will end. Reason (optional):`);
      if (why === null) return;
      void run(() => platformFetch(`/api/platform/hospitals/${h.code}/disable`, { method: "POST", body: { reason: why } }), `${h.name} disabled.`, load);
    } else {
      void run(() => platformFetch(`/api/platform/hospitals/${h.code}/enable`, { method: "POST" }), `${h.name} enabled.`, load);
    }
  };
  const rename = (h: HospitalRow) => {
    const name = window.prompt("New hospital name:", h.name);
    if (!name || name.trim() === h.name) return;
    void run(() => platformFetch(`/api/platform/hospitals/${h.code}`, { method: "PATCH", body: { name } }), "Hospital renamed.", load);
  };
  const resetAdminPassword = (h: HospitalRow) => {
    const username = window.prompt(`Username of the Super Admin of ${h.name}:`);
    if (!username) return;
    const password = window.prompt("New password (min 8 characters):");
    if (!password) return;
    void run(() => platformFetch(`/api/platform/hospitals/${h.code}/admin/reset-password`, { method: "POST", body: { username, new_password: password } }), "Password reset.");
  };
  const onboardAdmin = (h: HospitalRow) => {
    const username = window.prompt(`First Super Admin username for ${h.name}:`);
    if (!username) return;
    const password = window.prompt("Password (min 8 characters):");
    if (!password) return;
    void run(() => platformFetch(`/api/platform/hospitals/${h.code}/admin`, { method: "POST", body: { username, password } }), "Super Admin created.", load);
  };

  const backupNow = (h: HospitalRow) =>
    void run(() => platformFetch<{ file: string; rows: number }>(`/api/platform/hospitals/${h.code}/backup`, { method: "POST" }), `Encrypted backup of ${h.name} created.`, load);

  const startDelete = (h: HospitalRow) => { setDeleting(h); setConfirmCode(""); setDeleteError(null); };
  const confirmDelete = async () => {
    if (!deleting || deleteBusy) return;
    if (confirmCode.trim().toLowerCase() !== deleting.code) { setDeleteError("Type the hospital code exactly as shown."); return; }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await platformFetch(`/api/platform/hospitals/${deleting.code}/delete`, { method: "POST", body: { confirm_code: confirmCode.trim() } });
      setMessage({ kind: "ok", text: `${deleting.name} and all of its data were deleted.` });
      setDeleting(null);
      await load();
    } catch (error) {
      if (error instanceof PlatformApiError && error.status === 401) { setDeleting(null); fail(error, "Session ended."); }
      else setDeleteError(error instanceof Error ? error.message : "Could not delete the hospital.");
    } finally {
      setDeleteBusy(false);
    }
  };

  const openHospital = (h: HospitalRow) => { setTarget(h); setReason(""); setDialogError(null); };
  const confirmOpen = async () => {
    if (!target || opening) return;
    const text = reason.trim();
    if (text.length < MIN_REASON) { setDialogError(`Please write at least ${MIN_REASON} characters (${text.length} so far).`); return; }
    setOpening(true);
    setDialogError(null);
    try {
      await platformFetch(`/api/platform/hospitals/${target.code}/support-session`, { method: "POST", body: { reason: text } });
      window.location.assign("/dashboard");
    } catch (error) {
      if (error instanceof PlatformApiError && error.status === 401) { setTarget(null); fail(error, "Session ended."); }
      else setDialogError(error instanceof Error ? error.message : "Could not open the hospital.");
      setOpening(false);
    }
  };

  return (
    <div>
      {message && (
        <div role="alert" className={message.kind === "error" ? "login-error" : undefined}
          style={message.kind === "ok" ? { padding: "0.55rem 0.8rem", borderRadius: 8, background: "#e8f6ee", color: "#1d6b3f", fontWeight: 600 } : undefined}>
          {message.text}
        </div>
      )}

      {deleting && (
        <div role="dialog" aria-modal="true" aria-label={`Delete ${deleting.name}`}
          style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000, padding: "1rem" }}>
          <form onSubmit={(e) => { e.preventDefault(); void confirmDelete(); }}
            style={{ background: "#fff", color: "#0f172a", borderRadius: 12, padding: "1.25rem", width: "100%", maxWidth: 480, boxShadow: "0 10px 30px rgba(0,0,0,.3)" }}>
            <h3 style={{ marginTop: 0, color: "#a8263a" }}>Delete {deleting.name}?</h3>
            <p>This <strong>permanently deletes the hospital and all of its data</strong> — {deleting.user_count} user{deleting.user_count === 1 ? "" : "s"}, patients, billing, pharmacy, lab and every other record. It cannot be undone. If anything blocks the deletion, nothing is removed.</p>
            <label style={{ display: "block", fontWeight: 600 }}>
              Type <code>{deleting.code}</code> to confirm
              <input autoFocus value={confirmCode} onChange={(e) => { setConfirmCode(e.target.value); setDeleteError(null); }} autoComplete="off" spellCheck={false}
                style={{ width: "100%", marginTop: 6, padding: 8, borderRadius: 8, border: "1px solid #cbd5e1", font: "inherit" }} />
            </label>
            {deleteError && <div className="login-error" role="alert" style={{ margin: "0.5rem 0" }}>{deleteError}</div>}
            <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "0.9rem" }}>
              <Button type="button" variant="ghost" onClick={() => setDeleting(null)} disabled={deleteBusy}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={deleteBusy || confirmCode.trim().toLowerCase() !== deleting.code}
                style={{ background: "#a8263a", borderColor: "#a8263a" }}>{deleteBusy ? "Deleting..." : "Delete permanently"}</Button>
            </div>
          </form>
        </div>
      )}

      {target && (
        <div role="dialog" aria-modal="true" aria-label={`Open ${target.name}`}
          style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000, padding: "1rem" }}>
          <form onSubmit={(e) => { e.preventDefault(); void confirmOpen(); }}
            style={{ background: "#fff", color: "#0f172a", borderRadius: 12, padding: "1.25rem", width: "100%", maxWidth: 480, boxShadow: "0 10px 30px rgba(0,0,0,.3)" }}>
            <h3 style={{ marginTop: 0 }}>Open {target.name}</h3>
            <p className="muted">You will manage all of this hospital's modules and records as its Super Admin. Every action is logged under your name, and the session lasts 30 minutes.</p>
            <label style={{ display: "block", fontWeight: 600 }}>
              Reason for access
              <textarea autoFocus value={reason} rows={3} placeholder="e.g. Investigating billing ticket 42"
                onChange={(e) => { setReason(e.target.value); setDialogError(null); }}
                style={{ width: "100%", marginTop: 6, padding: 8, borderRadius: 8, border: "1px solid #cbd5e1", font: "inherit" }} />
            </label>
            <div className="muted" style={{ textAlign: "right", fontSize: "0.8rem" }}>{reason.trim().length}/{MIN_REASON} minimum</div>
            {dialogError && <div className="login-error" role="alert" style={{ margin: "0.5rem 0" }}>{dialogError}</div>}
            <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "0.75rem" }}>
              <Button type="button" variant="ghost" onClick={() => setTarget(null)} disabled={opening}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={opening || reason.trim().length < MIN_REASON}>{opening ? "Opening..." : "Open hospital"}</Button>
            </div>
          </form>
        </div>
      )}

      <div style={{ display: "grid", gap: "0.9rem", margin: "1rem 0 1.75rem" }}>
        {hospitals.map((h) => {
          const active = h.status === "active";
          const canOpen = isRoot && active && h.super_admin_count > 0 && h.id !== currentHospitalId;
          return (
            <section key={h.id} style={{ border: "1px solid #dbe3ee", borderRadius: 12, padding: "0.9rem 1.1rem", background: "#fff",
              boxShadow: "0 1px 2px rgba(15,23,42,.04)", opacity: active ? 1 : 0.88 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem", flexWrap: "wrap" }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "1.05rem" }}>{h.name}</strong>
                    <span style={{ fontSize: "0.72rem", fontWeight: 700, padding: "2px 8px", borderRadius: 999,
                      background: active ? "#e8f6ee" : "#fdecec", color: active ? "#1d6b3f" : "#a8263a" }}>{active ? "Active" : "Disabled"}</span>
                    {h.id === currentHospitalId && <span style={{ fontSize: "0.72rem", fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: "#e0ecff", color: "#1e3a8a" }}>Open now</span>}
                  </div>
                  <div className="muted" style={{ marginTop: 2 }}>{h.code}{!active && h.disabled_reason ? ` · ${h.disabled_reason}` : ""}</div>
                  <div className="muted" style={{ fontSize: "0.8rem" }}>Database: <code>{h.database || "shared"}</code>{h.database_size_bytes != null ? ` · ${bytes(h.database_size_bytes)}` : ""}</div>
                  <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginTop: 4 }}>
                    {[
                      { label: h.database_healthy === false ? "Database unreachable" : "Database healthy", bad: h.database_healthy === false },
                      { label: `Provisioning: ${h.provision_status || "ready"}`, bad: (h.provision_status || "ready") !== "ready" },
                      { label: `Migrations: ${h.migration_status || "n/a"}`, bad: h.migration_status === "failed", title: h.migration_error || h.schema_version || "" },
                    ].map((chip) => (
                      <span key={chip.label} title={chip.title} style={{ fontSize: "0.7rem", fontWeight: 700, padding: "2px 8px", borderRadius: 999,
                        background: chip.bad ? "#fdecec" : "#eef2f7", color: chip.bad ? "#a8263a" : "#334155" }}>{chip.label}</span>
                    ))}
                  </div>
                </div>
                <div style={{ display: "flex", gap: "1.5rem", flexWrap: "wrap", fontSize: "0.88rem" }}>
                  <div><div className="muted">Users</div><strong>{h.active_user_count}</strong> / {h.user_count}</div>
                  <div><div className="muted">Super Admins</div><strong>{h.super_admin_count}</strong>{h.super_admin_count === 0 ? " ⚠" : ""}</div>
                  <div><div className="muted">Last activity</div>{when(h.last_activity)}</div>
                  <div><div className="muted">Last backup</div>{when(h.last_backup_at)}</div>
                  <div><div className="muted">Created</div>{when(h.created_at)}</div>
                </div>
              </div>
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center", marginTop: "0.8rem", paddingTop: "0.8rem", borderTop: "1px solid #eef2f7" }}>
                {canOpen && <Button type="button" variant="primary" onClick={() => openHospital(h)}>Open hospital</Button>}
                {isRoot && h.database && h.database !== "shared" && <Button type="button" variant="ghost" onClick={() => backupNow(h)}>Back up now</Button>}
                <Button type="button" variant="ghost" onClick={() => rename(h)}>Rename</Button>
                {h.super_admin_count === 0 && <Button type="button" variant="ghost" onClick={() => onboardAdmin(h)}>Add Super Admin</Button>}
                <Button type="button" variant="ghost" onClick={() => resetAdminPassword(h)}>Reset admin password</Button>
                <Button type="button" variant="ghost" onClick={() => toggle(h)}>{active ? "Disable" : "Enable"}</Button>
                {isRoot && !active && h.id !== currentHospitalId && (
                  <Button type="button" variant="ghost" onClick={() => startDelete(h)} style={{ marginLeft: "auto", color: "#a8263a", borderColor: "#e7b4bc" }}>Delete…</Button>
                )}
              </div>
            </section>
          );
        })}
        {hospitals.length === 0 && <p className="muted">No hospitals yet.</p>}
      </div>

      <form onSubmit={createHospital} style={{ border: "1px solid #dbe3ee", borderRadius: 12, padding: "1.1rem 1.25rem", background: "#fff" }}>
        <h3 style={{ marginTop: 0 }}>Add hospital</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "0.75rem 1rem" }}>
          <Label>Hospital code<Input name="hospital_code" placeholder="city-general" required /></Label>
          <Label>Hospital name<Input name="hospital_name" placeholder="City General Hospital" /></Label>
        </div>
        <p className="muted" style={{ margin: "1rem 0 0.5rem" }}>First Super Admin (optional — can be added later)</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "0.75rem 1rem" }}>
          <Label>Username<Input name="admin_username" autoComplete="off" /></Label>
          <Label>Password<Input name="admin_password" type="password" autoComplete="new-password" /></Label>
          <Label>Full name<Input name="admin_full_name" /></Label>
          <Label>Email<Input name="admin_email" type="email" /></Label>
        </div>
        <div style={{ marginTop: "1rem" }}><Button type="submit" variant="primary">Create hospital</Button></div>
      </form>
    </div>
  );
}
