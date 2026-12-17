import type { FormEvent, ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Label, Select } from "../components/ui";
import ConfirmDialog from "../components/ui/ConfirmDialog";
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
  hospitals_with_own_database?: string[]; hospitals_on_shared_database?: string[];
};
type Tab = "dashboard" | "hospitals" | "organizations" | "isolation" | "admins" | "audit" | "account";

const field = (form: HTMLFormElement, name: string) => ((form.elements.namedItem(name) as HTMLInputElement | null)?.value || "").trim();
const when = (value?: string | null) => (value ? new Date(value).toLocaleString() : "—");
const formatBytes = (value?: number | null) => (value == null ? "—" : value >= 1048576 ? `${(value / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(value / 1024))} KB`);
const navPaths = {
  dashboard: "M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z",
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
  const [tab, setTab] = useState<Tab>("dashboard");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [admins, setAdmins] = useState<PlatformAdmin[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [orgs, setOrgs] = useState<Org[]>([]);
  type HospitalLite = {
    id: number; code: string; name: string; status?: string; database?: string; database_healthy?: boolean | null;
    database_size_bytes?: number | null; user_count?: number; active_user_count?: number; last_activity?: string | null;
    migration_status?: string | null; last_backup_at?: string | null;
  };
  const [allHospitals, setAllHospitals] = useState<HospitalLite[]>([]);
  const [grantEdit, setGrantEdit] = useState<{ org: Org; admin: OrgAdmin } | null>(null);
  const [grantSel, setGrantSel] = useState<number[]>([]);
  const [orgView, setOrgView] = useState<"overview" | "manage">("overview");
  const [addPick, setAddPick] = useState<Record<number, string>>({});
  const [isolation, setIsolation] = useState<Isolation | null>(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);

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

  const loadDashboard = useCallback(() => Promise.all([
    platformFetch<{ hospitals: HospitalLite[] }>("/api/platform/hospitals"),
    platformFetch<{ organizations: Org[] }>("/api/platform/organizations"),
    platformFetch<Isolation>("/api/platform/tenant-isolation"),
    platformFetch<{ entries: AuditEntry[] }>("/api/platform/audit-log?limit=8"),
    ...(admin?.is_root ? [platformFetch<{ admins: PlatformAdmin[] }>("/api/platform/admins")] : []),
  ]).then(([h, o, iso, log, adm]) => {
    setAllHospitals(h.hospitals);
    setOrgs(o.organizations);
    setIsolation(iso);
    setAudit(log.entries);
    if (adm) setAdmins(adm.admins);
  }).catch((e) => fail(e, "Unable to load platform dashboard.")), [admin?.is_root, fail]);

  useEffect(() => {
    if (!admin) return;
    if (tab === "dashboard") void loadDashboard();
    if (tab === "organizations") void loadOrgs();
    if (tab === "isolation") void loadIsolation();
    if (tab === "admins" && admin.is_root) void loadAdmins();
    if (tab === "audit") void loadAudit();
  }, [admin, tab, loadDashboard, loadAdmins, loadAudit, loadOrgs, loadIsolation]);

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
    ["dashboard", "Dashboard", navPaths.dashboard],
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
          <div className="pc-header-right">
            <button type="button" className="pc-header-user" onClick={() => setLogoutConfirmOpen(true)} title="Log out">
              <div className="pc-avatar">{(admin.full_name || admin.username).slice(0, 2).toUpperCase()}</div>
              <div className="pc-header-user-info">
                <strong>{admin.full_name || admin.username}</strong>
                <small>{admin.is_root ? "root" : "admin"}</small>
              </div>
            </button>
          </div>
        </header>
        {notice}
        <div className="pc-content">

        {tab === "dashboard" && (() => {
          const activeCount = allHospitals.filter((h) => h.status === "active").length;
          const disabledCount = allHospitals.length - activeCount;
          const healthyDbs = allHospitals.filter((h) => h.database_healthy === true).length;
          const assignedIds = new Set(orgs.flatMap((o) => o.hospitals.map((h) => h.id)));
          const unassignedCount = allHospitals.filter((h) => !assignedIds.has(h.id)).length;
          const totalGroupAdmins = orgs.reduce((n, o) => n + o.admins.length, 0);
          const activeGroupAdmins = orgs.reduce((n, o) => n + o.admins.filter((a) => a.status === "active").length, 0);
          const activePlatformAdmins = admins.filter((a) => a.status === "active").length;
          return (
            <>
              <div className="pc-kpi-grid">
                <div className="pc-kpi">
                  <span className="pc-kpi-label">Hospitals</span>
                  <span className="pc-kpi-val">{allHospitals.length}</span>
                  <span className="pc-kpi-sub">{activeCount} active · {disabledCount} disabled</span>
                </div>
                <div className="pc-kpi">
                  <span className="pc-kpi-label">Organizations</span>
                  <span className="pc-kpi-val">{orgs.length}</span>
                  <span className="pc-kpi-sub">{assignedIds.size} assigned · {unassignedCount} unassigned</span>
                </div>
                <div className="pc-kpi">
                  <span className="pc-kpi-label">Group admins</span>
                  <span className="pc-kpi-val">{totalGroupAdmins}</span>
                  <span className="pc-kpi-sub">{activeGroupAdmins} active across {orgs.length} org{orgs.length === 1 ? "" : "s"}</span>
                </div>
                <div className="pc-kpi">
                  <span className="pc-kpi-label">{admin.is_root ? "Platform admins" : "Database health"}</span>
                  <span className="pc-kpi-val">{admin.is_root ? admins.length : `${healthyDbs} / ${allHospitals.length}`}</span>
                  <span className="pc-kpi-sub">{admin.is_root ? `${activePlatformAdmins} active · ${healthyDbs}/${allHospitals.length} DBs healthy` : "isolated tenant databases"}</span>
                </div>
              </div>

              <section className="pc-card-flush">
                <header className="pc-card-head">
                  <h2>Hospital infrastructure &amp; health</h2>
                  <Button type="button" variant="ghost" onClick={() => void loadDashboard()}>Refresh</Button>
                </header>
                <div className="pc-table-wrap">
                  <table className="ui-table pc-table">
                    <thead>
                      <tr><th>Hospital</th><th>Code</th><th>Status</th><th>Database</th><th>Size</th><th>Users</th><th>Migration</th><th>Last backup</th></tr>
                    </thead>
                    <tbody>
                      {allHospitals.map((h) => (
                        <tr key={h.id}>
                          <td><strong>{h.name}</strong></td>
                          <td><span className="pc-mono">{h.code}</span></td>
                          <td><span className={`pc-badge${h.status === "active" ? "" : " off"}`}>{h.status ?? "—"}</span></td>
                          <td>
                            <span className={`pc-badge${h.database_healthy === false ? " off" : ""}`}>
                              {h.database_healthy === true ? "healthy" : h.database_healthy === false ? "unhealthy" : "—"}
                            </span>
                          </td>
                          <td>{formatBytes(h.database_size_bytes)}</td>
                          <td>{h.user_count != null ? `${h.active_user_count ?? 0} active / ${h.user_count}` : "—"}</td>
                          <td>{h.migration_status ?? "—"}</td>
                          <td>{when(h.last_backup_at)}</td>
                        </tr>
                      ))}
                      {allHospitals.length === 0 && <tr><td colSpan={8} className="muted">No hospitals provisioned yet.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>

              <div className="pc-dash-grid">
                <section className="pc-card">
                  <header className="pc-card-head" style={{ padding: 0, borderBottom: 0 }}>
                    <h2>Tenant isolation posture</h2>
                  </header>
                  {isolation ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
                      <div><strong>Row-level security:</strong> {isolation.rls_mode === "on" ? `on (${isolation.rls_enforced_tables}/${isolation.rls_expected_tables} tables)` : "off"}</div>
                      <div><strong>Tables tracked:</strong> {isolation.tables} ({isolation.tables_without_hospital_id.length} missing hospital_id)</div>
                      <div><strong>App role BYPASSRLS:</strong> {isolation.role_bypasses_rls ? "Yes (warning)" : "No"}</div>
                      <div><strong>Global unique keys:</strong> {isolation.global_unique_keys.length ? isolation.global_unique_keys.join(", ") : "none"}</div>
                    </div>
                  ) : (
                    <p className="muted" style={{ margin: 0 }}>Loading isolation posture…</p>
                  )}
                </section>

                <section className="pc-card">
                  <header className="pc-card-head" style={{ padding: 0, borderBottom: 0 }}>
                    <h2>Recent platform activity</h2>
                  </header>
                  {audit.length === 0 ? (
                    <p className="muted" style={{ margin: 0 }}>No recent events.</p>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
                      {audit.slice(0, 6).map((e) => (
                        <div key={e.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, borderBottom: "1px solid #eef2f6", paddingBottom: 6 }}>
                          <span><strong>{e.action}</strong> {e.hospital_code ? <span className="pc-mono">({e.hospital_code})</span> : null} · {e.admin || "system"}</span>
                          <span className={`pc-badge${e.outcome === "allowed" ? "" : " off"}`}>{e.outcome}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </>
          );
        })()}

        {tab === "hospitals" && <PlatformHospitalsPanel isRoot={admin.is_root} onUnauthorized={() => setAdmin(null)} />}

        {tab === "organizations" && (() => {
          const taken = new Set(orgs.flatMap((x) => x.hospitals.map((h) => h.id)));
          const unassigned = allHospitals.filter((h) => !taken.has(h.id));
          const addHospitalControl = (o: Org) => {
            const pick = addPick[o.id] || "";
            return unassigned.length === 0 ? (
              <span className="muted">No unassigned hospitals to add.</span>
            ) : (
              <>
                <Select value={pick} onChange={(e) => setAddPick((prev) => ({ ...prev, [o.id]: e.target.value }))} aria-label={`Hospital to add to ${o.name}`}>
                  <option value="">Select a hospital to add…</option>
                  {unassigned.map((h) => <option key={h.id} value={h.code}>{h.name} ({h.code})</option>)}
                </Select>
                <Button type="button" variant="ghost" disabled={!pick} onClick={() => {
                  void run(() => platformFetch(`/api/platform/organizations/${o.id}/hospitals`, { method: "POST", body: { hospital_code: pick } }), "Hospital added.", async () => {
                    setAddPick((prev) => ({ ...prev, [o.id]: "" })); await loadOrgs();
                  });
                }}>Add hospital</Button>
              </>
            );
          };
          return (
          <>
            <div className="pc-subtabs" role="tablist" aria-label="Organizations view">
              <Button type="button" variant={orgView === "overview" ? "primary" : "ghost"} role="tab" aria-selected={orgView === "overview"} onClick={() => setOrgView("overview")}>Overview</Button>
              <Button type="button" variant={orgView === "manage" ? "primary" : "ghost"} role="tab" aria-selected={orgView === "manage"} onClick={() => setOrgView("manage")}>Manage</Button>
            </div>
            {orgView === "overview" && (() => {
              const byId = new Map(allHospitals.map((h) => [h.id, h]));
              return (
                <>
                  <div className="pc-chips pc-summary">
                    <span className="pc-chip">{orgs.length} organization{orgs.length === 1 ? "" : "s"}</span>
                    <span className="pc-chip">{taken.size} hospital{taken.size === 1 ? "" : "s"} in organizations</span>
                    <span className="pc-chip">{orgs.reduce((n, o) => n + o.admins.length, 0)} group admin{orgs.reduce((n, o) => n + o.admins.length, 0) === 1 ? "" : "s"}</span>
                    <span className="pc-chip">{unassigned.length} unassigned hospital{unassigned.length === 1 ? "" : "s"}</span>
                  </div>
                  {orgs.length === 0 && <p className="muted">No organizations yet. Use the Manage tab to create one.</p>}
                  {orgs.map((o) => (
                    <section key={o.id} className="pc-section pc-org-card">
                      <h3 style={{ margin: 0 }}>{o.name} <span className="muted">({o.code})</span> <span className={`pc-badge${o.status === "active" ? "" : " off"}`}>{o.status}</span></h3>
                      <h4 className="pc-subhead">Hospitals ({o.hospitals.length})</h4>
                      {o.hospitals.length === 0 ? <p className="muted">No hospitals yet.</p> : (
                        <div className="pc-table-wrap"><table className="ui-table pc-table">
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
                        </table></div>
                      )}
                      {unassigned.length > 0 && (
                        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center", margin: "0.5rem 0" }}>
                          {addHospitalControl(o)}
                        </div>
                      )}
                      <h4 className="pc-subhead">Group admins ({o.admins.length})</h4>
                      {o.admins.length === 0 ? <p className="muted">No group admins.</p> : (
                        <div className="pc-table-wrap"><table className="ui-table pc-table">
                          <thead><tr><th>Username</th><th>Name</th><th>Email</th><th>Status</th><th>Can see</th></tr></thead>
                          <tbody>
                            {o.admins.map((a) => (
                              <tr key={a.id}>
                                <td>{a.username}</td><td>{a.full_name || "-"}</td><td>{a.email || "-"}</td><td>{a.status}</td>
                                <td>{o.hospitals.filter((h) => a.hospital_ids.includes(h.id)).map((h) => h.name).join(", ") || "nothing"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table></div>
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
                  {addHospitalControl(o)}
                  {o.hospitals.map((h) => (
                    <Button key={h.id} type="button" variant="ghost" onClick={() => {
                      if (window.confirm(`Remove ${h.name} from ${o.name}? Group admins lose access to it.`))
                        void run(() => platformFetch(`/api/platform/organizations/${o.id}/hospitals/${h.code}`, { method: "DELETE" }), "Hospital removed.", loadOrgs);
                    }}>Remove {h.name}</Button>
                  ))}
                </div>
                <div className="pc-table-wrap"><table className="ui-table pc-table">
                  <thead><tr><th>Group admin</th><th>Status</th><th>Can see</th><th>Actions</th></tr></thead>
                  <tbody>
                    {o.admins.map((a) => (
                      <tr key={a.id}>
                        <td>{a.username}</td><td>{a.status}</td>
                        <td>{o.hospitals.filter((h) => a.hospital_ids.includes(h.id)).map((h) => h.name).join(", ") || "nothing"}</td>
                        <td style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                          <Button type="button" variant="ghost" onClick={() => { setGrantEdit({ org: o, admin: a }); setGrantSel(a.hospital_ids); }}>Set hospitals</Button>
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
                </table></div>
                <form className="auth-form" onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const checked = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="hospital_id"]:checked'));
                  const ids = checked.map((el) => Number(el.value));
                  const toAttach = checked.filter((el) => el.dataset.unassigned === "1").map((el) => el.dataset.code || "");
                  void run(async () => {
                    // Hospitals not yet in this organization are attached first, so they can be granted in the same step.
                    for (const code of toAttach) {
                      await platformFetch(`/api/platform/organizations/${o.id}/hospitals`, { method: "POST", body: { hospital_code: code } });
                    }
                    await platformFetch(`/api/platform/organizations/${o.id}/admins`, { method: "POST", body: {
                      username: field(form, "username"), password: (form.elements.namedItem("password") as HTMLInputElement).value,
                      full_name: field(form, "full_name"), email: field(form, "email"), hospital_ids: ids } });
                  }, "Group admin created.", async () => { form.reset(); await loadOrgs(); });
                }}>
                  <h4>Add group admin</h4>
                  <Label>Username<Input name="username" required autoComplete="off" /></Label>
                  <Label>Password (min 10 characters)<Input name="password" type="password" required autoComplete="new-password" /></Label>
                  <Label>Full name<Input name="full_name" /></Label>
                  <Label>Email<Input name="email" type="email" /></Label>
                  <fieldset className="pc-checklist">
                    <legend>Hospitals they can open and manage</legend>
                    {o.hospitals.length === 0 && unassigned.length === 0 && <span className="muted">No hospitals available.</span>}
                    {o.hospitals.map((h) => (
                      <label key={h.id}><input type="checkbox" name="hospital_id" value={h.id} defaultChecked /> {h.name} <span className="muted">({h.code})</span></label>
                    ))}
                    {unassigned.map((h) => (
                      <label key={`u${h.id}`}><input type="checkbox" name="hospital_id" value={h.id} data-unassigned="1" data-code={h.code} /> {h.name} <span className="muted">({h.code}) — will be added to this organization</span></label>
                    ))}
                  </fieldset>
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
          );
        })()}

        {grantEdit && (
          <div role="dialog" aria-modal="true" aria-label={`Hospitals for ${grantEdit.admin.username}`} className="pc-modal-backdrop">
            <div className="pc-modal">
              <h3 style={{ marginTop: 0 }}>Hospitals {grantEdit.admin.username} can open</h3>
              <p className="muted">Only the hospitals ticked here appear in their group console, and only those can be opened and managed.</p>
              <fieldset className="pc-checklist">
                {grantEdit.org.hospitals.length === 0 && <span className="muted">This organization has no hospitals yet.</span>}
                {grantEdit.org.hospitals.map((h) => (
                  <label key={h.id}>
                    <input type="checkbox" checked={grantSel.includes(h.id)}
                      onChange={(e) => setGrantSel((prev) => (e.target.checked ? [...prev, h.id] : prev.filter((id) => id !== h.id)))} /> {h.name} <span className="muted">({h.code})</span>
                  </label>
                ))}
              </fieldset>
              <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "1rem", flexWrap: "wrap" }}>
                <Button type="button" variant="ghost" onClick={() => setGrantEdit(null)}>Cancel</Button>
                <Button type="button" variant="primary" onClick={() => {
                  const { org, admin: target } = grantEdit;
                  void run(() => platformFetch(`/api/platform/organizations/${org.id}/admins/${target.id}/hospitals`, { method: "PUT", body: { hospital_ids: grantSel } }),
                    "Access updated.", async () => { setGrantEdit(null); await loadOrgs(); });
                }}>Save</Button>
              </div>
            </div>
          </div>
        )}

        {tab === "isolation" && !isolation && <p className="muted">Loading isolation status…</p>}
        {tab === "isolation" && isolation && (() => {
          const missing = isolation.tables_without_hospital_id;
          const tagged = isolation.tables - missing.length;
          const rlsOn = isolation.rls_mode === "on";
          const rlsFull = rlsOn && isolation.rls_enforced_tables === isolation.rls_expected_tables;
          const own = isolation.hospitals_with_own_database ?? [];
          const shared = isolation.hospitals_on_shared_database ?? [];
          type Level = "ok" | "warn" | "bad";
          const checks: { level: Level; title: string; value: string; why: string; detail?: ReactNode }[] = [
            {
              level: missing.length ? "bad" : "ok",
              title: "Every record belongs to a hospital",
              value: `${tagged} of ${isolation.tables} tables tagged`,
              why: "Each business table has a hospital_id column, and new rows are stamped with the signed-in user's hospital automatically.",
              detail: missing.length ? <><strong>Missing hospital_id:</strong><div className="pc-chips">{missing.map((t) => <span key={t} className="pc-chip bad">{t}</span>)}</div></> : undefined,
            },
            {
              level: isolation.global_unique_keys.length ? "warn" : "ok",
              title: "Bill and record numbers are per hospital",
              value: isolation.global_unique_keys.length ? `${isolation.global_unique_keys.length} still shared` : "All per hospital",
              why: "Invoice, order, prescription and GRN numbers only need to be unique within a hospital, so two hospitals can both issue INV-0001.",
              detail: isolation.global_unique_keys.length ? <><strong>Still unique across all hospitals:</strong><div className="pc-chips">{isolation.global_unique_keys.map((k) => <span key={k} className="pc-chip bad">{k}</span>)}</div></> : undefined,
            },
            {
              level: rlsFull ? "ok" : rlsOn ? "bad" : "warn",
              title: "Database safety net (row-level security)",
              value: rlsOn ? `On — ${isolation.rls_enforced_tables} of ${isolation.rls_expected_tables} tables` : "Off",
              why: "When on, PostgreSQL itself hides other hospitals' rows, even if a query in the code forgets to filter by hospital.",
              detail: !rlsOn ? <>To enable: set <code>TENANT_RLS=on</code> in <code>backend/.env</code> and restart the backend. Test on staging first.</> : !rlsFull ? <>Some tables are not protected yet. Check the backend startup log for skipped tables.</> : undefined,
            },
            {
              level: isolation.role_bypasses_rls ? "bad" : "ok",
              title: "App database user can't skip the safety net",
              value: isolation.role_bypasses_rls ? "Superuser / BYPASSRLS" : "Normal user",
              why: "Row-level security does not apply to a superuser or a user with BYPASSRLS, so the app must connect as a normal user.",
              detail: isolation.role_bypasses_rls ? <>Change <code>DATABASE_URL</code> to a normal database user, otherwise row-level security protects nothing.</> : undefined,
            },
          ];
          const label: Record<Level, string> = { ok: "Pass", warn: "Attention", bad: "Action needed" };
          const passing = checks.filter((c) => c.level === "ok").length;
          const worst: Level = checks.some((c) => c.level === "bad") ? "bad" : checks.some((c) => c.level === "warn") ? "warn" : "ok";
          const summary: Record<Level, string> = {
            ok: "Hospital data is fully separated.",
            warn: "Hospital data is separated. One or more optional protections are not on yet.",
            bad: "There is a gap in hospital data separation. Review the items marked Action needed.",
          };
          return (
            <div className="pc-content">
              <section className={`pc-iso-banner ${worst}`}>
                <div>
                  <strong>{summary[worst]}</strong>
                  <p>This page checks that one hospital can never see or change another hospital's data. It is read-only.</p>
                </div>
                <div className="pc-iso-score"><b>{passing}/{checks.length}</b><span>checks passing</span></div>
                <Button type="button" variant="ghost" onClick={() => void loadIsolation()}>Refresh</Button>
              </section>

              <section className="pc-card-flush">
                <header className="pc-card-head"><h2>Isolation checks</h2></header>
                <ul className="pc-iso-list">
                  {checks.map((c) => (
                    <li key={c.title} className="pc-iso-row">
                      <span className={`pc-badge ${c.level === "ok" ? "" : c.level === "warn" ? "warn" : "off"}`}>{label[c.level]}</span>
                      <div className="pc-iso-text">
                        <strong>{c.title}</strong>
                        <p>{c.why}</p>
                        {c.detail && <div className="pc-iso-detail">{c.detail}</div>}
                      </div>
                      <span className="pc-iso-value">{c.value}</span>
                    </li>
                  ))}
                </ul>
              </section>

              <section className="pc-card-flush">
                <header className="pc-card-head"><h2>Where each hospital's data lives</h2></header>
                <div className="pc-iso-dbs">
                  <div>
                    <label>Own database ({own.length})</label>
                    <p>Fully separate database for this hospital.</p>
                    <div className="pc-chips">{own.length ? own.map((c) => <span key={c} className="pc-chip">{c}</span>) : <span className="muted">None</span>}</div>
                  </div>
                  <div>
                    <label>Shared database ({shared.length})</label>
                    <p>Kept apart by the checks above.</p>
                    <div className="pc-chips">{shared.length ? shared.map((c) => <span key={c} className="pc-chip">{c}</span>) : <span className="muted">None</span>}</div>
                  </div>
                </div>
              </section>
            </div>
          );
        })()}

        {tab === "admins" && admin.is_root && (
          <>
            <div className="pc-table-wrap"><table className="ui-table pc-table">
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
            </table></div>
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
            <div className="pc-table-wrap"><table className="ui-table pc-table">
              <thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Result</th><th>Hospital</th><th>Details</th></tr></thead>
              <tbody>
                {audit.map((e) => (
                  <tr key={e.id}><td>{when(e.created_at)}</td><td>{e.admin || "—"}</td><td>{e.action}</td><td>{e.outcome}</td><td>{e.hospital_code || "—"}</td><td style={{ maxWidth: 280, wordBreak: "break-word" }}>{e.details || ""}</td></tr>
                ))}
                {audit.length === 0 && <tr><td colSpan={6} className="muted">No entries.</td></tr>}
              </tbody>
            </table></div>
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
      <ConfirmDialog
        open={logoutConfirmOpen}
        onClose={() => setLogoutConfirmOpen(false)}
        onConfirm={() => {
          setLogoutConfirmOpen(false);
          void logout();
        }}
        title="Log out?"
        description="You will be signed out of this account."
        confirmLabel="Log out"
      />
    </div>
  );
}
