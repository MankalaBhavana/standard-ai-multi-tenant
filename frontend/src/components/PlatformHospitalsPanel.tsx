import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Label } from "./ui";
import ModulePicker, { type ModuleInfo } from "./ModulePicker";
import { PlatformApiError, platformFetch } from "../lib/platformApi";

export type HospitalRow = {
  id: number; code: string; name: string; status: "active" | "inactive";
  user_count: number; active_user_count: number; super_admin_count: number; last_activity: string | null; disabled_reason?: string | null;
  /** Name of the hospital's own database, or "shared" while it is still on the shared one. */
  database?: string; database_error?: boolean;
  database_healthy?: boolean | null; database_size_bytes?: number | null;
  provision_status?: string; schema_version?: string | null; migration_status?: string | null; migration_error?: string | null;
  /** Licensed modules; null = every module. */
  modules?: string[] | null;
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
  const [catalog, setCatalog] = useState<ModuleInfo[]>([]);
  const [modTarget, setModTarget] = useState<HospitalRow | null>(null);
  const [modSelected, setModSelected] = useState<Set<string>>(new Set());
  const [modBusy, setModBusy] = useState(false);
  const [newMode, setNewMode] = useState<"all" | "choose">("all");
  const [newSelected, setNewSelected] = useState<Set<string>>(new Set());

  const fail = useCallback((error: unknown, fallback: string) => {
    if (error instanceof PlatformApiError && error.status === 401) { onUnauthorized?.(); setMessage({ kind: "error", text: "Your platform session ended. Please sign in again." }); return; }
    setMessage({ kind: "error", text: error instanceof Error ? error.message : fallback });
  }, [onUnauthorized]);

  const load = useCallback(() => platformFetch<{ hospitals: HospitalRow[] }>("/api/platform/hospitals")
    .then((d) => setHospitals(d.hospitals)).catch((e) => fail(e, "Unable to load hospitals.")), [fail]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    platformFetch<{ modules: ModuleInfo[] }>("/api/platform/modules").then((d) => { setCatalog(d.modules); setNewSelected(new Set(d.modules.map((m) => m.key))); }).catch(() => undefined);
  }, []);

  const openModules = (h: HospitalRow) => { setModTarget(h); setModSelected(new Set(h.modules ?? catalog.map((m) => m.key))); };
  const saveModules = async () => {
    if (!modTarget || modBusy) return;
    setModBusy(true);
    const h = modTarget;
    await run(() => platformFetch(`/api/platform/hospitals/${h.code}/modules`, { method: "PUT", body: { modules: [...modSelected] } }),
      `Modules updated for ${h.name}.`, async () => { setModTarget(null); await load(); });
    setModBusy(false);
  };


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
    if (newMode === "choose") body.modules = [...newSelected];
    void run(() => platformFetch("/api/platform/hospitals", { method: "POST", body }), "Hospital created.", async () => { form.reset(); setNewMode("all"); setNewSelected(new Set(catalog.map((m) => m.key))); await load(); });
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

      {modTarget && (
        <div role="dialog" aria-modal="true" aria-label={`Modules for ${modTarget.name}`}
          style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000, padding: "1rem" }}>
          <div className="pc-dialog">
            <h3 style={{ marginTop: 0 }}>Modules for {modTarget.name}</h3>
            <p className="muted" style={{ marginTop: 0 }}>Choose what this hospital can use. Changes apply on its users' next page load.</p>
            <ModulePicker catalog={catalog} selected={modSelected} onChange={setModSelected} />
            <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "1rem" }}>
              <Button type="button" variant="ghost" onClick={() => setModTarget(null)} disabled={modBusy}>Cancel</Button>
              <Button type="button" variant="primary" onClick={() => void saveModules()} disabled={modBusy}>{modBusy ? "Saving..." : "Save modules"}</Button>
            </div>
          </div>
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

      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12, margin: "0 0 1rem" }}>
        <span className="pc-pill"><span className="pc-dot" aria-hidden="true" />{hospitals.filter((h) => h.status === "active").length} Active Hospitals</span>
        <a href="#add-hospital" className="ui-button primary" style={{ textDecoration: "none" }}>+ Add hospital</a>
      </div>
      <div style={{ display: "grid", gap: 16, margin: "0 0 1.5rem" }}>
        {hospitals.map((h) => {
          const active = h.status === "active";
          const canOpen = isRoot && active && h.super_admin_count > 0 && h.id !== currentHospitalId;
          const chips = [
            { label: h.database_healthy === false ? "Database unreachable" : "Database healthy", bad: h.database_healthy === false, title: "" },
            { label: `Provisioning: ${h.provision_status || "ready"}`, bad: (h.provision_status || "ready") !== "ready", title: "" },
            { label: `Migrations: ${h.migration_status || "n/a"}`, bad: h.migration_status === "failed", title: h.migration_error || h.schema_version || "" },
            { label: h.modules == null ? "All modules" : `${h.modules.length} of ${catalog.length || "?"} modules`, bad: false, title: "Modules this hospital may use" },
          ];
          return (
            <article key={h.id} className="pc-card" style={{ opacity: active ? 1 : 0.88 }}>
              <div className="pc-card-top">
                <div style={{ minWidth: 0, display: "grid", gap: 8 }}>
                  <div className="pc-title-row">
                    <h2>{h.name}</h2>
                    <span className={`pc-badge${active ? "" : " off"}`}>{active ? "Active" : "Disabled"}</span>
                    {h.id === currentHospitalId && <span className="pc-badge now">Open now</span>}
                    <span className="pc-mono">{h.code}</span>
                  </div>
                  {!active && h.disabled_reason && <span className="pc-mono">{h.disabled_reason}</span>}
                  <span className="pc-mono">Database: {h.database || "shared"}{h.database_size_bytes != null ? ` · ${bytes(h.database_size_bytes)}` : ""}</span>
                  <div className="pc-chips">
                    {chips.map((c) => <span key={c.label} title={c.title} className={`pc-chip${c.bad ? " bad" : ""}`}>{c.label}</span>)}
                  </div>
                </div>
                <div className="pc-metrics">
                  <div><label>Users</label><b>{h.active_user_count} / {h.user_count}</b></div>
                  <div><label>Super Admins</label><b>{h.super_admin_count}{h.super_admin_count === 0 ? " ⚠" : ""}</b></div>
                  <div><label>Last activity</label><span>{when(h.last_activity)}</span></div>
                  <div><label>Last backup</label><span>{when(h.last_backup_at)}</span></div>
                  <div><label>Created</label><span>{when(h.created_at)}</span></div>
                </div>
              </div>
              <footer className="pc-actions">
                {canOpen && <Button type="button" variant="primary" onClick={() => openHospital(h)}>Open hospital</Button>}
                {isRoot && h.database && h.database !== "shared" && <Button type="button" variant="ghost" onClick={() => backupNow(h)}>Back up now</Button>}
                <Button type="button" variant="ghost" onClick={() => openModules(h)} disabled={!catalog.length}>Manage modules</Button>
                <Button type="button" variant="ghost" onClick={() => rename(h)}>Rename</Button>
                {h.super_admin_count === 0 && <Button type="button" variant="primary" onClick={() => onboardAdmin(h)}>Add Super Admin</Button>}
                <Button type="button" variant="ghost" onClick={() => resetAdminPassword(h)}>Reset admin password</Button>
                <Button type="button" variant="ghost" className="pc-danger" onClick={() => toggle(h)}>{active ? "Disable" : "Enable"}</Button>
                {isRoot && !active && h.id !== currentHospitalId && (
                  <Button type="button" variant="ghost" className="pc-danger" onClick={() => startDelete(h)} style={{ marginLeft: "auto" }}>Delete…</Button>
                )}
              </footer>
            </article>
          );
        })}
        {hospitals.length === 0 && <p className="muted">No hospitals yet.</p>}
      </div>

      <form id="add-hospital" onSubmit={createHospital} className="pc-section">
        <h3 style={{ marginTop: 0 }}>Add hospital</h3>
        <p className="muted" style={{ marginTop: 0 }}>Provision a new hospital database and optionally assign its first Super Administrator.</p>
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
        <p className="muted" style={{ margin: "1rem 0 0.5rem" }}>Modules this hospital can use</p>
        <div style={{ display: "flex", gap: "1.25rem", flexWrap: "wrap", marginBottom: 8 }}>
          <label><input type="radio" name="module_mode" checked={newMode === "all"} onChange={() => setNewMode("all")} /> All modules (default)</label>
          <label><input type="radio" name="module_mode" checked={newMode === "choose"} onChange={() => setNewMode("choose")} /> Choose modules</label>
        </div>
        {newMode === "choose" && <ModulePicker catalog={catalog} selected={newSelected} onChange={setNewSelected} />}
        <div style={{ marginTop: "1rem" }}><Button type="submit" variant="primary">Create hospital</Button></div>
      </form>
    </div>
  );
}
