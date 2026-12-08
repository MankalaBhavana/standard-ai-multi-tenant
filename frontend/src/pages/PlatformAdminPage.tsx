import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Label, Select } from "../components/ui";
import AuthView from "../components/AuthView";
import HospitalBrand from "../components/HospitalBrand";
import PlatformHospitalsPanel from "../components/PlatformHospitalsPanel";
import { PlatformApiError, platformFetch } from "../lib/platformApi";

type PlatformAdmin = { id: number; username: string; full_name?: string | null; email?: string | null; is_root: boolean; status?: string; last_login_at?: string | null };
type AuditEntry = { id: number; admin: string | null; action: string; outcome: string; hospital_code: string | null; details: string | null; created_at: string | null };
type OrgAdmin = { id: number; username: string; full_name?: string | null; email?: string | null; status: string; hospital_ids: number[] };
type Org = { id: number; code: string; name: string; status: string; hospitals: { id: number; code: string; name: string }[]; admins: OrgAdmin[] };
type Isolation = {
  rls_mode: string; tables: number; tables_without_hospital_id: string[]; rls_enforced_tables: number; rls_expected_tables: number;
  role_bypasses_rls: boolean; global_unique_keys: string[];
};
type Tab = "hospitals" | "organizations" | "isolation" | "admins" | "audit" | "account";

const field = (form: HTMLFormElement, name: string) => ((form.elements.namedItem(name) as HTMLInputElement | null)?.value || "").trim();
const when = (value?: string | null) => (value ? new Date(value).toLocaleString() : "—");
const navPaths = {
  hospitals: "M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6",
  organizations: "M3 21h18M6 21V9h6v12M12 21V4h6v17",
  isolation: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4",
  admins: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
  audit: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6",
};

/** Platform (vendor) console. Manages hospitals only; it has no access to any hospital's patient data. */
export default function PlatformAdminPage() {
  const [admin, setAdmin] = useState<PlatformAdmin | null>(null);
  const [checking, setChecking] = useState(true);
  const [tab, setTab] = useState<Tab>("hospitals");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [admins, setAdmins] = useState<PlatformAdmin[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [orgs, setOrgs] = useState<Org[]>([]);
  type HospitalLite = { id: number; code: string; name: string; status?: string; database?: string; database_healthy?: boolean | null; user_count?: number; active_user_count?: number; last_activity?: string | null };
  const [allHospitals, setAllHospitals] = useState<HospitalLite[]>([]);
  const [orgView, setOrgView] = useState<"overview" | "manage">("overview");
  const [addPick, setAddPick] = useState<Record<number, string>>({});
  const [isolation, setIsolation] = useState<Isolation | null>(null);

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

  const loadAdmins = useCallback(() => platformFetch<{ admins: PlatformAdmin[] }>("/api/platform/admins")
    .then((d) => setAdmins(d.admins)).catch((e) => fail(e, "Unable to load platform admins.")), [fail]);
  const loadAudit = useCallback(() => platformFetch<{ entries: AuditEntry[] }>("/api/platform/audit-log?limit=200")
    .then((d) => setAudit(d.entries)).catch((e) => fail(e, "Unable to load the audit log.")), [fail]);

  const loadOrgs = useCallback(() => Promise.all([
    platformFetch<{ organizations: Org[] }>("/api/platform/organizations"),
    platformFetch<{ hospitals: HospitalLite[] }>("/api/platform/hospitals"),
  ]).then(([d, h]) => { setOrgs(d.organizations); setAllHospitals(h.hospitals); })
    .catch((e) => fail(e, "Unable to load organizations.")), [fail]);
  const loadIsolation = useCallback(() => platformFetch<Isolation>("/api/platform/tenant-isolation")
    .then(setIsolation).catch((e) => fail(e, "Unable to read isolation status.")), [fail]);

  useEffect(() => {
    if (!admin) return;
    if (tab === "organizations") void loadOrgs();
    if (tab === "isolation") void loadIsolation();
    if (tab === "admins" && admin.is_root) void loadAdmins();
    if (tab === "audit") void loadAudit();
  }, [admin, tab, loadAdmins, loadAudit, loadOrgs, loadIsolation]);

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

  const login = async (username: string, password: string) => {
    setMessage(null);
    try {
      const data = await platformFetch<{ admin: PlatformAdmin }>("/api/platform/auth/login", { method: "POST", body: { username, password } });
      setAdmin(data.admin);
    } catch (error) {
      throw new Error(error instanceof PlatformApiError && error.status === 403 ? error.message : "Invalid credentials");
    }
  };

  const logout = async () => {
    await platformFetch("/api/platform/auth/logout", { method: "POST" }).catch(() => undefined);
    setAdmin(null);
    setAdmins([]); setAudit([]);
  };

  const notice = message && (
    <div role="alert" className={message.kind === "error" ? "login-error" : "alert-success"} style={message.kind === "ok" ? { padding: "0.55rem 0.8rem", borderRadius: 8, background: "#e8f6ee", color: "#1d6b3f", fontWeight: 600 } : undefined}>
      {message.text}
    </div>
  );

  if (checking) return <div className="auth-page">Checking session...</div>;

  if (!admin) return <AuthView variant="platform" onLogin={login} />;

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

  const navMain: [Tab, string, string][] = [
    ["hospitals", "Hospitals", navPaths.hospitals], ["organizations", "Organizations", navPaths.organizations],
    ["isolation", "Data isolation", navPaths.isolation], ...(admin.is_root ? [["admins", "Platform admins", navPaths.admins] as [Tab, string, string]] : []),
    ["audit", "Audit log", navPaths.audit],
  ];

  return (
    <div className="pc-shell">
      <aside className="pc-side">
        <div>
          <div className="pc-logo">
            <HospitalBrand variant="sidebar" />
          </div>
          <nav className="pc-nav" role="tablist" aria-label="Platform administration navigation">
            <div className="pc-nav-label"><span>Platform console</span><span className="pc-count">{navMain.length}</span></div>
            {navMain.map(([id, label, path]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => { setMessage(null); setTab(id); }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
                {label}
              </button>
            ))}
            <div className="pc-nav-label"><span>Account</span></div>
            <button type="button" role="tab" aria-selected={tab === "account"} onClick={() => { setMessage(null); setTab("account"); }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></svg>
              My account
            </button>
          </nav>
        </div>
        <div className="pc-user">
          <div className="pc-user-row">
            <div className="pc-avatar">{(admin.full_name || admin.username).slice(0, 2).toUpperCase()}</div>
            <div><span>{admin.full_name || admin.username}</span><small>{admin.is_root ? "root" : "admin"}</small></div>
          </div>
          <nav className="pc-nav" style={{ marginTop: 0 }}>
            <button type="button" onClick={() => void logout()}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></svg>
              Sign out
            </button>
          </nav>
        </div>
      </aside>

      <main className="pc-main">
        <header className="pc-header">
          <div>
            <h1>{tab === "account" ? "My account" : navMain.find(([id]) => id === tab)?.[1] ?? "Platform Admin Console"}</h1>
            <p>Manage provisioned hospitals, isolated databases, and super administrators.</p>
          </div>
        </header>
        {notice}
        <div className="pc-content">

        {tab === "hospitals" && <PlatformHospitalsPanel isRoot={admin.is_root} onUnauthorized={() => setAdmin(null)} />}

        {tab === "organizations" && (
          <>
            <div style={{ display: "flex", gap: "0.5rem", marginBottom: "1rem" }} role="tablist" aria-label="Organizations view">
              <Button type="button" variant={orgView === "overview" ? "primary" : "ghost"} role="tab" aria-selected={orgView === "overview"} onClick={() => setOrgView("overview")}>Overview</Button>
              <Button type="button" variant={orgView === "manage" ? "primary" : "ghost"} role="tab" aria-selected={orgView === "manage"} onClick={() => setOrgView("manage")}>Manage</Button>
            </div>
            {orgView === "overview" && (() => {
              const byId = new Map(allHospitals.map((h) => [h.id, h]));
              const assigned = new Set(orgs.flatMap((o) => o.hospitals.map((h) => h.id)));
              const unassigned = allHospitals.filter((h) => !assigned.has(h.id));
              return (
                <>
                  <div className="pc-chips" style={{ marginBottom: "1rem" }}>
                    <span className="pc-chip">{orgs.length} organization{orgs.length === 1 ? "" : "s"}</span>
                    <span className="pc-chip">{assigned.size} hospital{assigned.size === 1 ? "" : "s"} in organizations</span>
                    <span className="pc-chip">{orgs.reduce((n, o) => n + o.admins.length, 0)} group admin{orgs.reduce((n, o) => n + o.admins.length, 0) === 1 ? "" : "s"}</span>
                    <span className="pc-chip">{unassigned.length} unassigned hospital{unassigned.length === 1 ? "" : "s"}</span>
                  </div>
                  {orgs.length === 0 && <p className="muted">No organizations yet. Use the Manage tab to create one.</p>}
                  {orgs.map((o) => (
                    <section key={o.id} className="pc-section" style={{ marginBottom: "1rem" }}>
                      <h3 style={{ margin: 0 }}>{o.name} <span className="muted">({o.code})</span> <span className={`pc-badge${o.status === "active" ? "" : " off"}`}>{o.status}</span></h3>
                      <h4 style={{ margin: "1rem 0 0.4rem" }}>Hospitals ({o.hospitals.length})</h4>
                      {o.hospitals.length === 0 ? <p className="muted">No hospitals yet.</p> : (
                        <table className="ui-table" style={{ width: "100%" }}>
                          <thead><tr><th>Hospital</th><th>Code</th><th>Status</th><th>Database</th><th>Users</th><th>Last activity</th></tr></thead>
                          <tbody>
                            {o.hospitals.map((h) => {
                              const d = byId.get(h.id);
                              return (
                                <tr key={h.id}>
                                  <td>{h.name}</td><td>{h.code}</td><td>{d?.status ?? "-"}</td>
                                  <td>{d?.database ?? "-"}{d?.database_healthy === false ? " (unhealthy)" : ""}</td>
                                  <td>{d?.user_count != null ? `${d.active_user_count ?? 0} active / ${d.user_count}` : "-"}</td>
                                  <td>{d?.last_activity ? new Date(d.last_activity).toLocaleString() : "-"}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      )}
                      <h4 style={{ margin: "1rem 0 0.4rem" }}>Group admins ({o.admins.length})</h4>
                      {o.admins.length === 0 ? <p className="muted">No group admins.</p> : (
                        <table className="ui-table" style={{ width: "100%" }}>
                          <thead><tr><th>Username</th><th>Name</th><th>Email</th><th>Status</th><th>Can see</th></tr></thead>
                          <tbody>
                            {o.admins.map((a) => (
                              <tr key={a.id}>
                                <td>{a.username}</td><td>{a.full_name || "-"}</td><td>{a.email || "-"}</td><td>{a.status}</td>
                                <td>{o.hospitals.filter((h) => a.hospital_ids.includes(h.id)).map((h) => h.name).join(", ") || "nothing"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </section>
                  ))}
                  {unassigned.length > 0 && (
                    <section className="pc-section">
                      <h3 style={{ margin: 0 }}>Not in any organization</h3>
                      <div className="pc-chips">{unassigned.map((h) => <span key={h.id} className="pc-chip">{h.name} ({h.code})</span>)}</div>
                    </section>
                  )}
                </>
              );
            })()}
            {orgView === "manage" && (
          <>
            {orgs.map((o) => (
              <section key={o.id} className="pc-section">
                <h3 style={{ margin: 0 }}>{o.name} <span className="muted">({o.code})</span></h3>
                <p className="muted" style={{ margin: "0.25rem 0" }}>Hospitals: {o.hospitals.length ? o.hospitals.map((h) => h.name).join(", ") : "none yet"}</p>
                <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", margin: "0.4rem 0" }}>
                  {(() => {
                    // A hospital belongs to at most one organization, so only offer the unassigned ones.
                    const taken = new Set(orgs.flatMap((x) => x.hospitals.map((h) => h.id)));
                    const available = allHospitals.filter((h) => !taken.has(h.id));
                    const pick = addPick[o.id] || "";
                    return available.length === 0 ? (
                      <span className="muted">No unassigned hospitals to add.</span>
                    ) : (
                      <>
                        <Select value={pick} onChange={(e) => setAddPick((prev) => ({ ...prev, [o.id]: e.target.value }))} aria-label={`Hospital to add to ${o.name}`}>
                          <option value="">Select a hospital to add…</option>
                          {available.map((h) => <option key={h.id} value={h.code}>{h.name} ({h.code})</option>)}
                        </Select>
                        <Button type="button" variant="ghost" disabled={!pick} onClick={() => {
                          void run(() => platformFetch(`/api/platform/organizations/${o.id}/hospitals`, { method: "POST", body: { hospital_code: pick } }), "Hospital added.", async () => {
                            setAddPick((prev) => ({ ...prev, [o.id]: "" })); await loadOrgs();
                          });
                        }}>Add hospital</Button>
                      </>
                    );
                  })()}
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
            <form className="auth-form pc-section" onSubmit={(event) => {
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
          </>
        )}

        {tab === "isolation" && isolation && (
          <div className="pc-section">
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
            <form className="auth-form pc-section" onSubmit={createPlatformAdmin}>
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
          <div className="pc-section" style={{ overflowX: "auto" }}>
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
          <form className="auth-form pc-section" onSubmit={changePassword}>
            <h3>Change password</h3>
            <Label>Current password<Input name="current_password" type="password" required autoComplete="current-password" /></Label>
            <Label>New password (min 10 characters)<Input name="new_password" type="password" required autoComplete="new-password" /></Label>
            <Button type="submit" variant="primary">Change password</Button>
          </form>
        )}
        </div>
      </main>
    </div>
  );
}
