import { useCallback, useEffect, useState } from "react";
import { Input, Label } from "../components/ui";
import ConfirmDialog from "../components/ui/ConfirmDialog";
import AuthView from "../components/AuthView";
import HospitalBrand from "../components/HospitalBrand";
import { PlatformApiError, platformFetch } from "../lib/platformApi";

type Hospital = { id: number; code: string; name: string };
type Row = {
  hospital_id: number; code: string; name: string; patients_total: number; patients_new: number; appointments: number;
  admissions: number; invoices: number; billed: number; collected: number; outstanding: number; refunded: number;
};
type Report = { hospitals: Row[]; totals: Record<string, number>; from: string; to: string };
type Section = "dashboard" | "hospitals" | "report";

const money = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const initials = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase() || "GA";
};

/** Hospital-group console: the hospitals granted to this admin (open one to work in it) and consolidated figures. */
export default function OrgPortalPage() {
  const [admin, setAdmin] = useState<{ username: string; full_name?: string | null; organization_name: string } | null>(null);
  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [checking, setChecking] = useState(true);
  const [section, setSection] = useState<Section>("dashboard");
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 29 * 86400000)));
  const [to, setTo] = useState(() => isoDay(new Date()));
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);

  useEffect(() => {
    platformFetch<{ admin: any; hospitals: Hospital[] }>("/api/org/auth/me")
      .then((d) => { setAdmin(d.admin); setHospitals(d.hospitals); })
      .catch(() => setAdmin(null))
      .finally(() => setChecking(false));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const query = new URLSearchParams({ from, to });
    selected.forEach((id) => query.append("hospital_id", String(id)));
    try {
      setReport(await platformFetch<Report>(`/api/org/reports/summary?${query.toString()}`));
    } catch (e) {
      if (e instanceof PlatformApiError && e.status === 401) { setAdmin(null); setError("Your session ended. Please sign in again."); }
      else setError(e instanceof Error ? e.message : "Unable to load the report.");
    } finally {
      setLoading(false);
    }
  }, [from, to, selected]);

  useEffect(() => { if (admin) void load(); }, [admin, load]);

  const login = async (username: string, password: string) => {
    setError(null);
    try {
      const data = await platformFetch<{ admin: any; hospitals: Hospital[] }>("/api/org/auth/login", { method: "POST", body: { username, password } });
      setAdmin(data.admin); setHospitals(data.hospitals);
    } catch (e) {
      if (e instanceof PlatformApiError && (e.status === 0 || e.status >= 500)) {
        throw new Error("Unable to reach the server. Please try again.");
      }
      throw new Error(e instanceof PlatformApiError && e.status === 403 ? e.message : "Invalid credentials");
    }
  };

  const openHospital = async (h: Hospital) => {
    if (opening) return;
    setOpening(h.code);
    setOpenError(null);
    try {
      await platformFetch(`/api/org/hospitals/${h.code}/open`, { method: "POST" });
      window.location.assign("/dashboard");
    } catch (e) {
      if (e instanceof PlatformApiError && e.status === 401) { setAdmin(null); return; }
      setOpenError(e instanceof Error ? e.message : "Could not open the hospital.");
      setOpening(null);
    }
  };

  const logout = async () => {
    await platformFetch("/api/org/auth/logout", { method: "POST" }).catch(() => undefined);
    setAdmin(null); setReport(null); setHospitals([]);
  };

  if (checking) return <div className="auth-page">Checking session...</div>;

  if (!admin) return <AuthView variant="organization" onLogin={login} />;

  const displayName = admin.full_name || admin.username;

  return (
    <div className="pc-shell">
      {/* Left Navy Blue Side Panel */}
      <aside className="pc-side">
        <div>
          <div className="pc-logo">
            <HospitalBrand variant="sidebar" />
          </div>
          <nav className="pc-nav" role="tablist" aria-label="Group console navigation">
            <div className="pc-nav-label">
              <span>Group console</span>
              <span className="pc-count">{hospitals.length}</span>
            </div>
            <button type="button" role="tab" aria-selected={section === "dashboard"} onClick={() => setSection("dashboard")}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z" /></svg>
              Dashboard
            </button>
            <button type="button" role="tab" aria-selected={section === "hospitals"} onClick={() => setSection("hospitals")}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6" /></svg>
              Your Hospitals
            </button>
            <button type="button" role="tab" aria-selected={section === "report"} onClick={() => setSection("report")}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3v18h18M7 16v-4M12 16V8M17 16v-7" /></svg>
              Consolidated Report
            </button>

            {hospitals.length > 0 && (
              <>
                <div className="pc-nav-label"><span>Granted hospitals</span></div>
                {hospitals.map((h) => (
                  <button key={h.id} type="button" disabled={opening !== null} onClick={() => void openHospital(h)} title={`Open ${h.name}`}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 21V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v16M15 9h3a2 2 0 0 1 2 2v10M2 21h20M8 7h2M8 11h2M8 15h2" /></svg>
                    {opening === h.code ? `Opening ${h.name}…` : h.name}
                  </button>
                ))}
              </>
            )}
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

      {/* Main Workspace */}
      <main className="pc-main">
        <header className="pc-header">
          <div>
            <h1>{admin.organization_name}</h1>
            <p>Group console · {displayName}</p>
          </div>
          <div className="pc-header-right">
            <span className="pc-pill">
              <span className="pc-dot" aria-hidden="true" />
              {hospitals.length} Granted Hospital{hospitals.length === 1 ? "" : "s"}
            </span>
            <button type="button" className="pc-header-user" onClick={() => setLogoutConfirmOpen(true)} title="Log out">
              <div className="pc-avatar">{initials(displayName)}</div>
              <div className="pc-header-user-info">
                <strong>{displayName}</strong>
                <small>Group console</small>
              </div>
            </button>
          </div>
        </header>

        {/* Dashboard Page */}
        {section === "dashboard" && (() => {
          const maxBilled = Math.max(1, ...(report?.hospitals || []).map((r) => r.billed || 0));
          const hospitalById = new Map(hospitals.map((h) => [h.id, h]));
          return (
            <>
              <div className="pc-kpi-grid">
                <div className="pc-kpi">
                  <span className="pc-kpi-label">Granted hospitals</span>
                  <span className="pc-kpi-val">{hospitals.length}</span>
                  <span className="pc-kpi-sub">accessible from this console</span>
                </div>
                <div className="pc-kpi">
                  <span className="pc-kpi-label">Organization</span>
                  <span className="pc-kpi-val" style={{ fontSize: 18 }}>{admin.organization_name}</span>
                  <span className="pc-kpi-sub">Hospital group</span>
                </div>
                <div className="pc-kpi">
                  <span className="pc-kpi-label">Group admin</span>
                  <span className="pc-kpi-val" style={{ fontSize: 18 }}>{displayName}</span>
                  <span className="pc-kpi-sub">@{admin.username}</span>
                </div>
                <div className="pc-kpi">
                  <span className="pc-kpi-label">Report window</span>
                  <span className="pc-kpi-val" style={{ fontSize: 18 }}>{report ? `${report.from}` : from}</span>
                  <span className="pc-kpi-sub">to {report ? report.to : to}</span>
                </div>
              </div>

              {openError && <div className="login-error" role="alert">{openError}</div>}
              {error && <div className="login-error" role="alert">{error}</div>}

              <section className="pc-card-flush" aria-label="Hospital performance overview">
                <header className="pc-card-head">
                  <h2>Hospital comparison ({report ? `${report.from} – ${report.to}` : "Loading…"})</h2>
                  <button type="button" className="pc-btn-navy" disabled={loading} onClick={() => void load()}>
                    {loading ? "Refreshing…" : "Refresh"}
                  </button>
                </header>
                <div className="pc-table-wrap">
                  <table className="ui-table pc-table">
                    <thead>
                      <tr>
                        <th scope="col">Hospital</th>
                        <th scope="col" className="pc-num">Patients</th>
                        <th scope="col" className="pc-num">Appointments</th>
                        <th scope="col" className="pc-num">Billed</th>
                        <th scope="col" className="pc-num">Collected</th>
                        <th scope="col" style={{ minWidth: 140 }}>Billing share</th>
                        <th scope="col" className="pc-num">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(report?.hospitals || []).map((r) => {
                        const h = hospitalById.get(r.hospital_id);
                        const pct = Math.round(((r.billed || 0) / maxBilled) * 100);
                        return (
                          <tr key={r.hospital_id}>
                            <td><strong>{r.name}</strong></td>
                            <td className="pc-num">{r.patients_total}</td>
                            <td className="pc-num">{r.appointments}</td>
                            <td className="pc-num">{money(r.billed)}</td>
                            <td className="pc-num">{money(r.collected)}</td>
                            <td>
                              <div className="pc-bar-track" title={`${money(r.billed)} billed`}>
                                <div className="pc-bar-fill" style={{ width: `${pct}%` }} />
                              </div>
                            </td>
                            <td className="pc-num">
                              {h && (
                                <button type="button" className="pc-btn-navy" disabled={opening !== null} onClick={() => void openHospital(h)}>
                                  {opening === h.code ? "Opening..." : "Open hospital"}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {!loading && (report?.hospitals || []).length === 0 && (
                        <tr><td colSpan={7} className="muted">No hospitals are granted to your account.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          );
        })()}

        {/* Your Hospitals Page */}
        {section === "hospitals" && (
        <section id="your-hospitals" aria-label="Your hospitals" className="pc-card-flush">
          <header className="pc-card-head">
            <h2>Your hospitals ({hospitals.length})</h2>
          </header>
          {openError && <div className="login-error" role="alert" style={{ margin: "12px 24px 0" }}>{openError}</div>}
          {hospitals.length === 0 ? (
            <p className="muted" style={{ padding: "16px 24px", margin: 0 }}>No hospitals have been granted to you yet. Ask the platform team to give you access.</p>
          ) : (
            <div className="pc-table-wrap">
              <table className="ui-table pc-table">
                <thead>
                  <tr>
                    <th scope="col">Hospital</th>
                    <th scope="col">Code</th>
                    <th scope="col" className="pc-num">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {hospitals.map((h) => (
                    <tr key={h.id}>
                      <td><strong>{h.name}</strong></td>
                      <td><span className="pc-mono">{h.code}</span></td>
                      <td className="pc-num">
                        <button type="button" className="pc-btn-navy" disabled={opening !== null} onClick={() => void openHospital(h)}>
                          {opening === h.code ? "Opening..." : "Open hospital"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        )}

        {/* Consolidated Report Page */}
        {section === "report" && (
        <section id="consolidated-report" aria-label="Consolidated report" className="pc-card">
          <header className="pc-card-head" style={{ padding: 0, borderBottom: 0 }}>
            <h2>Consolidated report</h2>
          </header>

          <form className="pc-org-controls" onSubmit={(e) => { e.preventDefault(); void load(); }}>
            <div className="pc-org-dates">
              <Label>From<Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Label>
              <Label>To<Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Label>
              <button type="submit" className="pc-btn-navy" style={{ padding: "9px 16px", fontSize: 13 }} disabled={loading}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" /></svg>
                {loading ? "Loading..." : "Refresh"}
              </button>
            </div>

            <div className="pc-org-filter">
              <span className="pc-org-filter-label">Hospitals (none selected = all {hospitals.length} granted)</span>
              <div className="pc-org-checks">
                {hospitals.map((h) => (
                  <label key={h.id}>
                    <input type="checkbox" checked={selected.includes(h.id)}
                      onChange={(e) => setSelected((prev) => (e.target.checked ? [...prev, h.id] : prev.filter((id) => id !== h.id)))} />
                    <span>{h.name}</span>
                  </label>
                ))}
              </div>
            </div>
          </form>

          {error && <div className="login-error" role="alert">{error}</div>}

          {report && (
            <>
              <div className="pc-table-wrap">
                <table className="ui-table pc-table">
                  <thead>
                    <tr>
                      <th scope="col">Hospital</th>
                      <th scope="col" className="pc-num">Patients</th>
                      <th scope="col" className="pc-num">New</th>
                      <th scope="col" className="pc-num">Appointments</th>
                      <th scope="col" className="pc-num">Admissions</th>
                      <th scope="col" className="pc-num">Invoices</th>
                      <th scope="col" className="pc-num">Billed</th>
                      <th scope="col" className="pc-num">Collected</th>
                      <th scope="col" className="pc-num">Outstanding</th>
                      <th scope="col" className="pc-num">Refunded</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.hospitals.map((r) => (
                      <tr key={r.hospital_id}>
                        <td><strong>{r.name}</strong></td>
                        <td className="pc-num">{r.patients_total}</td>
                        <td className="pc-num">{r.patients_new}</td>
                        <td className="pc-num">{r.appointments}</td>
                        <td className="pc-num">{r.admissions}</td>
                        <td className="pc-num">{r.invoices}</td>
                        <td className="pc-num">{money(r.billed)}</td>
                        <td className="pc-num">{money(r.collected)}</td>
                        <td className="pc-num">{money(r.outstanding)}</td>
                        <td className="pc-num">{money(r.refunded)}</td>
                      </tr>
                    ))}
                    {report.hospitals.length === 0 && (
                      <tr><td colSpan={10} className="muted">No hospitals are granted to your account.</td></tr>
                    )}
                    {report.hospitals.length > 0 && (
                      <tr className="pc-total-row">
                        <td>Total</td>
                        <td className="pc-num">{report.totals.patients_total}</td>
                        <td className="pc-num">{report.totals.patients_new}</td>
                        <td className="pc-num">{report.totals.appointments}</td>
                        <td className="pc-num">{report.totals.admissions}</td>
                        <td className="pc-num">{report.totals.invoices}</td>
                        <td className="pc-num">{money(report.totals.billed)}</td>
                        <td className="pc-num">{money(report.totals.collected)}</td>
                        <td className="pc-num">{money(report.totals.outstanding)}</td>
                        <td className="pc-num">{money(report.totals.refunded)}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <p className="pc-org-note">
                Each hospital&apos;s records stay separate; totals are only a sum of the rows above for {report.from} – {report.to}.
              </p>
            </>
          )}
        </section>
        )}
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
