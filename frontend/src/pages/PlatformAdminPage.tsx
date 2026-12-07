import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Label } from "../components/ui";
import { PlatformApiError, platformFetch } from "../lib/platformApi";

type PlatformAdmin = { id: number; username: string; full_name?: string | null; email?: string | null; is_root: boolean; status?: string; last_login_at?: string | null };
type HospitalRow = {
  id: number; code: string; name: string; status: "active" | "inactive";
  user_count: number; active_user_count: number; super_admin_count: number; last_activity: string | null; disabled_reason?: string | null;
};
type AuditEntry = { id: number; admin: string | null; action: string; outcome: string; hospital_code: string | null; details: string | null; created_at: string | null };
type OrgAdmin = { id: number; username: string; full_name?: string | null; status: string; hospital_ids: number[] };
type Org = { id: number; code: string; name: string; status: string; hospitals: { id: number; code: string; name: string }[]; admins: OrgAdmin[] };
type Isolation = {
  rls_mode: string; tables: number; tables_without_hospital_id: string[]; rls_enforced_tables: number; rls_expected_tables: number;
  role_bypasses_rls: boolean; global_unique_keys: string[];
};
type Tab = "hospitals" | "organizations" | "isolation" | "admins" | "audit" | "account";

const field = (form: HTMLFormElement, name: string) => ((form.elements.namedItem(name) as HTMLInputElement | null)?.value || "").trim();
const when = (value?: string | null) => (value ? new Date(value).toLocaleString() : "—");

/** Platform (vendor) console. Manages hospitals only; it has no access to any hospital's patient data. */
export default function PlatformAdminPage() {
  const [admin, setAdmin] = useState<PlatformAdmin | null>(null);
  const [checking, setChecking] = useState(true);
  const [tab, setTab] = useState<Tab>("hospitals");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [hospitals, setHospitals] = useState<HospitalRow[]>([]);
  const [admins, setAdmins] = useState<PlatformAdmin[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [orgs, setOrgs] = useState<Org[]>([]);
  const [isolation, setIsolation] = useState<Isolation | null>(null);
  const [openTarget, setOpenTarget] = useState<HospitalRow | null>(null);
  const [openReason, setOpenReason] = useState("");
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  const fail = useCallback((error: unknown, fallback: string) => {
    if (error instanceof PlatformApiError && error.status === 401) {
      setAdmin(null);
      setMessage({ kind: "error", text: "Your session ended. Please sign in again." });
      return;
    }
    setMessage({ kind: "error", text: error instanceof Error ? error.message : fallback });
  }, []);

  useEffect(() => {
    platformFetch<{ admin: PlatformAdmin }>("/api/platform/auth/me")
      .then((data) => setAdmin(data.admin))
      .catch(() => setAdmin(null))
      .finally(() => setChecking(false));
  }, []);

  const loadHospitals = useCallback(() => platformFetch<{ hospitals: HospitalRow[] }>("/api/platform/hospitals")
    .then((d) => setHospitals(d.hospitals)).catch((e) => fail(e, "Unable to load hospitals.")), [fail]);
  const loadAdmins = useCallback(() => platformFetch<{ admins: PlatformAdmin[] }>("/api/platform/admins")
    .then((d) => setAdmins(d.admins)).catch((e) => fail(e, "Unable to load platform admins.")), [fail]);
  const loadAudit = useCallback(() => platformFetch<{ entries: AuditEntry[] }>("/api/platform/audit-log?limit=200")
    .then((d) => setAudit(d.entries)).catch((e) => fail(e, "Unable to load the audit log.")), [fail]);

  const loadOrgs = useCallback(() => platformFetch<{ organizations: Org[] }>("/api/platform/organizations")
    .then((d) => setOrgs(d.organizations)).catch((e) => fail(e, "Unable to load organizations.")), [fail]);
  const loadIsolation = useCallback(() => platformFetch<Isolation>("/api/platform/tenant-isolation")
    .then(setIsolation).catch((e) => fail(e, "Unable to read isolation status.")), [fail]);

  useEffect(() => {
    if (!admin) return;
    if (tab === "organizations") { void loadOrgs(); void loadHospitals(); }
    if (tab === "isolation") void loadIsolation();
    if (tab === "hospitals") void loadHospitals();
    if (tab === "admins" && admin.is_root) void loadAdmins();
    if (tab === "audit") void loadAudit();
  }, [admin, tab, loadHospitals, loadAdmins, loadAudit, loadOrgs, loadIsolation]);

  const run = async (action: () => Promise<unknown>, success: string, after?: () => Promise<unknown> | void) => {
    setMessage(null);
    try {
      await action();
      setMessage({ kind: "ok", text: success });
      await after?.();
    } catch (error) {
      fail(error, "Request failed.");
    }
  };

  const login = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setMessage(null);
    try {
      const data = await platformFetch<{ admin: PlatformAdmin }>("/api/platform/auth/login", {
        method: "POST", body: { username: field(form, "username"), password: (form.elements.namedItem("password") as HTMLInputElement).value },
      });
      setAdmin(data.admin);
    } catch (error) {
      setMessage({ kind: "error", text: error instanceof PlatformApiError && error.status === 403 ? error.message : "Invalid credentials" });
    }
  };

  const logout = async () => {
    await platformFetch("/api/platform/auth/logout", { method: "POST" }).catch(() => undefined);
    setAdmin(null);
    setHospitals([]); setAdmins([]); setAudit([]);
  };

  const notice = message && (
    <div role="alert" className={message.kind === "error" ? "login-error" : "alert-success"} style={message.kind === "ok" ? { padding: "0.55rem 0.8rem", borderRadius: 8, background: "#e8f6ee", color: "#1d6b3f", fontWeight: 600 } : undefined}>
      {message.text}
    </div>
  );

  if (checking) return <div className="auth-page">Checking session...</div>;

  if (!admin) {
    return (
      <div className="auth-page">
        <div className="auth-card platform-admin-card">
          <h1>Platform Admin Console</h1>
          <p className="hint">Hospital sign-in is at <a href="/">/</a>.</p>
          <form className="auth-form" onSubmit={login}>
            <Label>Username<Input name="username" autoComplete="username" required /></Label>
            <Label>Password<Input name="password" type="password" autoComplete="current-password" required /></Label>
            {notice}
            <Button type="submit" variant="primary">Sign in</Button>
          </form>
        </div>
      </div>
    );
  }

  const createHospital = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const username = field(form, "admin_username");
    const body: Record<string, unknown> = { hospital_code: field(form, "hospital_code").toLowerCase(), name: field(form, "hospital_name") || undefined };
    if (username) {
      body.admin = {
        username, password: (form.elements.namedItem("admin_password") as HTMLInputElement).value,
        full_name: field(form, "admin_full_name"), email: field(form, "admin_email"),
      };
    }
    void run(() => platformFetch("/api/platform/hospitals", { method: "POST", body }), "Hospital created.", async () => { form.reset(); await loadHospitals(); });
  };

  const toggle = (h: HospitalRow) => {
    if (h.status === "active") {
      const reason = window.prompt(`Disable ${h.name}? All of its sessions will end. Reason (optional):`);
      if (reason === null) return;
      void run(() => platformFetch(`/api/platform/hospitals/${h.code}/disable`, { method: "POST", body: { reason } }), `${h.name} disabled.`, loadHospitals);
    } else {
      void run(() => platformFetch(`/api/platform/hospitals/${h.code}/enable`, { method: "POST" }), `${h.name} enabled.`, loadHospitals);
    }
  };

  const MIN_REASON = 10;
  const openHospital = (h: HospitalRow) => { setOpenTarget(h); setOpenReason(""); setOpenError(null); };
  const confirmOpenHospital = async () => {
    if (!openTarget || opening) return;
    const reason = openReason.trim();
    if (reason.length < MIN_REASON) { setOpenError(`Please write at least ${MIN_REASON} characters (${reason.length} so far).`); return; }
    setOpening(true);
    setOpenError(null);
    try {
      await platformFetch(`/api/platform/hospitals/${openTarget.code}/support-session`, { method: "POST", body: { reason } });
      window.location.assign("/dashboard");
    } catch (error) {
      if (error instanceof PlatformApiError && error.status === 401) { setOpenTarget(null); fail(error, "Session ended."); }
      else setOpenError(error instanceof Error ? error.message : "Could not open the hospital.");
      setOpening(false);
    }
  };

  const rename = (h: HospitalRow) => {
    const name = window.prompt("New hospital name:", h.name);
    if (!name || name.trim() === h.name) return;
    void run(() => platformFetch(`/api/platform/hospitals/${h.code}`, { method: "PATCH", body: { name } }), "Hospital renamed.", loadHospitals);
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
    void run(() => platformFetch(`/api/platform/hospitals/${h.code}/admin`, { method: "POST", body: { username, password } }), "Super Admin created.", loadHospitals);
  };

  const createPlatformAdmin = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    void run(() => platformFetch("/api/platform/admins", { method: "POST", body: {
      username: field(form, "username"), password: (form.elements.namedItem("password") as HTMLInputElement).value,
      full_name: field(form, "full_name"), email: field(form, "email"), is_root: (form.elements.namedItem("is_root") as HTMLInputElement).checked,
    } }), "Platform admin created.", async () => { form.reset(); await loadAdmins(); });
  };

  const changePassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value;
    void run(() => platformFetch("/api/platform/auth/change-password", { method: "POST", body: { current_password: value("current_password"), new_password: value("new_password") } }),
      "Password changed. Your other sessions were signed out.", () => form.reset());
  };

  return (
    <div className="auth-page">
      <div className="auth-card platform-admin-card" style={{ maxWidth: 1000, width: "100%" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem" }}>
          <div>
            <h1 style={{ margin: 0 }}>Platform Admin Console</h1>
            <p className="muted" style={{ margin: 0 }}>{admin.full_name || admin.username}{admin.is_root ? " · root" : ""}</p>
          </div>
          <Button type="button" variant="ghost" onClick={() => void logout()}>Sign out</Button>
        </div>

        {openTarget && (
          <div role="dialog" aria-modal="true" aria-label={`Open ${openTarget.name}`}
            style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000, padding: "1rem" }}>
            <form onSubmit={(e) => { e.preventDefault(); void confirmOpenHospital(); }}
              style={{ background: "#fff", color: "#0f172a", borderRadius: 12, padding: "1.25rem", width: "100%", maxWidth: 480, boxShadow: "0 10px 30px rgba(0,0,0,.3)" }}>
              <h3 style={{ marginTop: 0 }}>Open {openTarget.name}</h3>
              <p className="muted">You will manage all of this hospital's modules and records as its Super Admin. Every action is logged under your name, and the session lasts 30 minutes.</p>
              <label style={{ display: "block", fontWeight: 600 }}>
                Reason for access
                <textarea autoFocus value={openReason} onChange={(e) => { setOpenReason(e.target.value); setOpenError(null); }} rows={3}
                  placeholder="e.g. Investigating billing ticket 42"
                  style={{ width: "100%", marginTop: 6, padding: 8, borderRadius: 8, border: "1px solid #cbd5e1", font: "inherit" }} />
              </label>
              <div className="muted" style={{ textAlign: "right", fontSize: "0.8rem" }}>{openReason.trim().length}/{MIN_REASON} minimum</div>
              {openError && <div className="login-error" role="alert" style={{ margin: "0.5rem 0" }}>{openError}</div>}
              <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "0.75rem" }}>
                <Button type="button" variant="ghost" onClick={() => setOpenTarget(null)} disabled={opening}>Cancel</Button>
                <Button type="submit" variant="primary" disabled={opening || openReason.trim().length < MIN_REASON}>{opening ? "Opening..." : "Open hospital"}</Button>
              </div>
            </form>
          </div>
        )}

        <div role="tablist" style={{ display: "flex", gap: "0.5rem", margin: "1rem 0", flexWrap: "wrap" }}>
          {([["hospitals", "Hospitals"], ["organizations", "Organizations"], ["isolation", "Data isolation"], ...(admin.is_root ? [["admins", "Platform admins"]] : []), ["audit", "Audit log"], ["account", "My account"]] as [Tab, string][]).map(([id, label]) => (
            <Button key={id} type="button" role="tab" aria-selected={tab === id} variant={tab === id ? "primary" : "ghost"} onClick={() => { setMessage(null); setTab(id); }}>{label}</Button>
          ))}
        </div>
        {notice}

        {tab === "hospitals" && (
          <>
            <div style={{ overflowX: "auto" }}>
              <table className="ui-table" style={{ width: "100%" }}>
                <thead><tr><th>Hospital</th><th>Status</th><th>Users</th><th>Super Admins</th><th>Last activity</th><th>Actions</th></tr></thead>
                <tbody>
                  {hospitals.map((h) => (
                    <tr key={h.id}>
                      <td><strong>{h.name}</strong><br /><span className="muted">{h.code}</span></td>
                      <td>{h.status}{h.status === "inactive" && h.disabled_reason ? ` (${h.disabled_reason})` : ""}</td>
                      <td>{h.active_user_count}/{h.user_count}</td>
                      <td>{h.super_admin_count}{h.super_admin_count === 0 ? " ⚠" : ""}</td>
                      <td>{when(h.last_activity)}</td>
                      <td style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                        {admin.is_root && h.status === "active" && h.super_admin_count > 0 && (
                          <Button type="button" variant="primary" onClick={() => openHospital(h)}>Open hospital</Button>
                        )}
                        <Button type="button" variant="ghost" onClick={() => rename(h)}>Rename</Button>
                        {h.super_admin_count === 0 && <Button type="button" variant="ghost" onClick={() => onboardAdmin(h)}>Add Super Admin</Button>}
                        <Button type="button" variant="ghost" onClick={() => resetAdminPassword(h)}>Reset admin password</Button>
                        <Button type="button" variant="ghost" onClick={() => toggle(h)}>{h.status === "active" ? "Disable" : "Enable"}</Button>
                      </td>
                    </tr>
                  ))}
                  {hospitals.length === 0 && <tr><td colSpan={6} className="muted">No hospitals yet.</td></tr>}
                </tbody>
              </table>
            </div>
            <form className="auth-form" onSubmit={createHospital}>
              <h3>Add hospital</h3>
              <Label>Hospital code<Input name="hospital_code" placeholder="city-general" required /></Label>
              <Label>Hospital name<Input name="hospital_name" placeholder="City General Hospital" /></Label>
              <p className="muted">First Super Admin (optional — can be added later):</p>
              <Label>Username<Input name="admin_username" autoComplete="off" /></Label>
              <Label>Password<Input name="admin_password" type="password" autoComplete="new-password" /></Label>
              <Label>Full name<Input name="admin_full_name" /></Label>
              <Label>Email<Input name="admin_email" type="email" /></Label>
              <Button type="submit" variant="primary">Create hospital</Button>
            </form>
          </>
        )}

        {tab === "organizations" && (
          <>
            {orgs.map((o) => (
              <section key={o.id} style={{ border: "1px solid #cbd5e1", borderRadius: 8, padding: "0.8rem 1rem", margin: "0 0 1rem" }}>
                <h3 style={{ margin: 0 }}>{o.name} <span className="muted">({o.code})</span></h3>
                <p className="muted" style={{ margin: "0.25rem 0" }}>Hospitals: {o.hospitals.length ? o.hospitals.map((h) => h.name).join(", ") : "none yet"}</p>
                <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", margin: "0.4rem 0" }}>
                  <Button type="button" variant="ghost" onClick={() => {
                    const code = window.prompt("Hospital code to add to this organization:");
                    if (code) void run(() => platformFetch(`/api/platform/organizations/${o.id}/hospitals`, { method: "POST", body: { hospital_code: code.trim().toLowerCase() } }), "Hospital added.", loadOrgs);
                  }}>Add hospital</Button>
                  {o.hospitals.map((h) => (
                    <Button key={h.id} type="button" variant="ghost" onClick={() => {
                      if (window.confirm(`Remove ${h.name} from ${o.name}? Group admins lose access to it.`))
                        void run(() => platformFetch(`/api/platform/organizations/${o.id}/hospitals/${h.code}`, { method: "DELETE" }), "Hospital removed.", loadOrgs);
                    }}>Remove {h.name}</Button>
                  ))}
                </div>
                <table className="ui-table" style={{ width: "100%" }}>
                  <thead><tr><th>Group admin</th><th>Status</th><th>Can see</th><th>Actions</th></tr></thead>
                  <tbody>
                    {o.admins.map((a) => (
                      <tr key={a.id}>
                        <td>{a.username}</td><td>{a.status}</td>
                        <td>{o.hospitals.filter((h) => a.hospital_ids.includes(h.id)).map((h) => h.name).join(", ") || "nothing"}</td>
                        <td style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                          <Button type="button" variant="ghost" onClick={() => {
                            const list = window.prompt(`Hospital codes ${a.username} may see (comma separated):\n${o.hospitals.map((h) => h.code).join(", ")}`);
                            if (list === null) return;
                            const ids = o.hospitals.filter((h) => list.split(",").map((c) => c.trim().toLowerCase()).includes(h.code)).map((h) => h.id);
                            void run(() => platformFetch(`/api/platform/organizations/${o.id}/admins/${a.id}/hospitals`, { method: "PUT", body: { hospital_ids: ids } }), "Access updated.", loadOrgs);
                          }}>Set hospitals</Button>
                          <Button type="button" variant="ghost" onClick={() => void run(() => platformFetch(`/api/platform/organizations/${o.id}/admins/${a.id}/${a.status === "active" ? "deactivate" : "activate"}`, { method: "POST" }), "Updated.", loadOrgs)}>
                            {a.status === "active" ? "Deactivate" : "Activate"}
                          </Button>
                          <Button type="button" variant="ghost" onClick={() => {
                            const password = window.prompt(`New password for ${a.username} (min 10 characters):`);
                            if (password) void run(() => platformFetch(`/api/platform/organizations/${o.id}/admins/${a.id}/reset-password`, { method: "POST", body: { new_password: password } }), "Password reset.");
                          }}>Reset password</Button>
                        </td>
                      </tr>
                    ))}
                    {o.admins.length === 0 && <tr><td colSpan={4} className="muted">No group admins.</td></tr>}
                  </tbody>
                </table>
                <form className="auth-form" onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const codes = field(form, "hospital_codes").toLowerCase().split(",").map((c) => c.trim()).filter(Boolean);
                  const ids = o.hospitals.filter((h) => codes.includes(h.code)).map((h) => h.id);
                  void run(() => platformFetch(`/api/platform/organizations/${o.id}/admins`, { method: "POST", body: {
                    username: field(form, "username"), password: (form.elements.namedItem("password") as HTMLInputElement).value,
                    full_name: field(form, "full_name"), email: field(form, "email"), hospital_ids: ids } }), "Group admin created.", async () => { form.reset(); await loadOrgs(); });
                }}>
                  <h4>Add group admin</h4>
                  <Label>Username<Input name="username" required autoComplete="off" /></Label>
                  <Label>Password (min 10 characters)<Input name="password" type="password" required autoComplete="new-password" /></Label>
                  <Label>Full name<Input name="full_name" /></Label>
                  <Label>Email<Input name="email" type="email" /></Label>
                  <Label>Hospital codes they may see (comma separated)<Input name="hospital_codes" placeholder={o.hospitals.map((h) => h.code).join(", ")} /></Label>
                  <Button type="submit" variant="primary">Create group admin</Button>
                </form>
              </section>
            ))}
            {orgs.length === 0 && <p className="muted">No organizations yet.</p>}
            <form className="auth-form" onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              void run(() => platformFetch("/api/platform/organizations", { method: "POST", body: { code: field(form, "code").toLowerCase(), name: field(form, "name") } }),
                "Organization created.", async () => { form.reset(); await loadOrgs(); });
            }}>
              <h3>Add organization</h3>
              <Label>Code<Input name="code" placeholder="city-group" required /></Label>
              <Label>Name<Input name="name" placeholder="City Hospitals Group" required /></Label>
              <Button type="submit" variant="primary">Create organization</Button>
            </form>
            <p className="muted">Group admins sign in at <a href="/org">/org</a> and see consolidated, read-only figures for the hospitals granted to them.</p>
          </>
        )}

        {tab === "isolation" && isolation && (
          <div>
            <p><strong>Row-level security:</strong> {isolation.rls_mode === "on" ? `on — ${isolation.rls_enforced_tables} of ${isolation.rls_expected_tables} tables enforced` : "off (set TENANT_RLS=on after verifying on staging)"}</p>
            {isolation.role_bypasses_rls && <div className="login-error" role="alert">The database role is a superuser or has BYPASSRLS, so row-level security would NOT protect anything. Connect the app as a normal role.</div>}
            <p><strong>Tables:</strong> {isolation.tables}. Missing hospital_id: {isolation.tables_without_hospital_id.length ? isolation.tables_without_hospital_id.join(", ") : "none"}.</p>
            <p><strong>Business numbers still unique across hospitals:</strong> {isolation.global_unique_keys.length ? isolation.global_unique_keys.join(", ") : "none — all are per hospital"}.</p>
          </div>
        )}

        {tab === "admins" && admin.is_root && (
          <>
            <table className="ui-table" style={{ width: "100%" }}>
              <thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Status</th><th>Last login</th><th>Actions</th></tr></thead>
              <tbody>
                {admins.map((a) => (
                  <tr key={a.id}>
                    <td>{a.username}</td><td>{a.full_name || "—"}</td><td>{a.is_root ? "Root" : "Admin"}</td><td>{a.status}</td><td>{when(a.last_login_at)}</td>
                    <td style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                      {a.status === "active"
                        ? <Button type="button" variant="ghost" onClick={() => void run(() => platformFetch(`/api/platform/admins/${a.id}/deactivate`, { method: "POST" }), `${a.username} deactivated.`, loadAdmins)}>Deactivate</Button>
                        : <Button type="button" variant="ghost" onClick={() => void run(() => platformFetch(`/api/platform/admins/${a.id}/activate`, { method: "POST" }), `${a.username} activated.`, loadAdmins)}>Activate</Button>}
                      <Button type="button" variant="ghost" onClick={() => {
                        const password = window.prompt(`New password for ${a.username} (min 10 characters):`);
                        if (password) void run(() => platformFetch(`/api/platform/admins/${a.id}/reset-password`, { method: "POST", body: { new_password: password } }), "Password reset.");
                      }}>Reset password</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <form className="auth-form" onSubmit={createPlatformAdmin}>
              <h3>Add platform admin</h3>
              <Label>Username<Input name="username" required autoComplete="off" /></Label>
              <Label>Password (min 10 characters)<Input name="password" type="password" required autoComplete="new-password" /></Label>
              <Label>Full name<Input name="full_name" /></Label>
              <Label>Email<Input name="email" type="email" /></Label>
              <label><input type="checkbox" name="is_root" /> Root (can manage platform admins)</label>
              <Button type="submit" variant="primary">Create platform admin</Button>
            </form>
          </>
        )}

        {tab === "audit" && (
          <div style={{ overflowX: "auto" }}>
            <table className="ui-table" style={{ width: "100%" }}>
              <thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Result</th><th>Hospital</th><th>Details</th></tr></thead>
              <tbody>
                {audit.map((e) => (
                  <tr key={e.id}><td>{when(e.created_at)}</td><td>{e.admin || "—"}</td><td>{e.action}</td><td>{e.outcome}</td><td>{e.hospital_code || "—"}</td><td style={{ maxWidth: 280, wordBreak: "break-word" }}>{e.details || ""}</td></tr>
                ))}
                {audit.length === 0 && <tr><td colSpan={6} className="muted">No entries.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === "account" && (
          <form className="auth-form" onSubmit={changePassword}>
            <h3>Change password</h3>
            <Label>Current password<Input name="current_password" type="password" required autoComplete="current-password" /></Label>
            <Label>New password (min 10 characters)<Input name="new_password" type="password" required autoComplete="new-password" /></Label>
            <Button type="submit" variant="primary">Change password</Button>
          </form>
        )}
      </div>
    </div>
  );
}
