import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Label } from "../components/ui";
import { PlatformApiError, platformFetch } from "../lib/platformApi";

type Hospital = { id: number; code: string; name: string };
type Row = {
  hospital_id: number; code: string; name: string; patients_total: number; patients_new: number; appointments: number;
  admissions: number; invoices: number; billed: number; collected: number; outstanding: number; refunded: number;
};
type Report = { hospitals: Row[]; totals: Record<string, number>; from: string; to: string };

const money = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Hospital-group console: read-only, consolidated figures for the hospitals granted to this admin. */
export default function OrgPortalPage() {
  const [admin, setAdmin] = useState<{ username: string; full_name?: string | null; organization_name: string } | null>(null);
  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 29 * 86400000)));
  const [to, setTo] = useState(() => isoDay(new Date()));
  const [loading, setLoading] = useState(false);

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

  const login = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setError(null);
    try {
      const data = await platformFetch<{ admin: any; hospitals: Hospital[] }>("/api/org/auth/login", {
        method: "POST",
        body: { username: (form.elements.namedItem("username") as HTMLInputElement).value.trim(), password: (form.elements.namedItem("password") as HTMLInputElement).value },
      });
      setAdmin(data.admin); setHospitals(data.hospitals);
    } catch (e) {
      setError(e instanceof PlatformApiError && e.status === 403 ? e.message : "Invalid credentials");
    }
  };

  const logout = async () => {
    await platformFetch("/api/org/auth/logout", { method: "POST" }).catch(() => undefined);
    setAdmin(null); setReport(null); setHospitals([]);
  };

  if (checking) return <div className="auth-page">Checking session...</div>;

  if (!admin) {
    return (
      <div className="auth-page">
        <div className="auth-card platform-admin-card">
          <h1>Group Console</h1>
          <p className="hint">Hospital sign-in is at <a href="/">/</a>.</p>
          <form className="auth-form" onSubmit={login}>
            <Label>Username<Input name="username" autoComplete="username" required /></Label>
            <Label>Password<Input name="password" type="password" autoComplete="current-password" required /></Label>
            {error && <div className="login-error" role="alert">{error}</div>}
            <Button type="submit" variant="primary">Sign in</Button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <div className="auth-card platform-admin-card" style={{ maxWidth: 1100, width: "100%" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem" }}>
          <div>
            <h1 style={{ margin: 0 }}>{admin.organization_name}</h1>
            <p className="muted" style={{ margin: 0 }}>Consolidated report · read-only · {admin.full_name || admin.username}</p>
          </div>
          <Button type="button" variant="ghost" onClick={() => void logout()}>Sign out</Button>
        </div>

        <form className="auth-form" style={{ margin: "1rem 0" }} onSubmit={(e) => { e.preventDefault(); void load(); }}>
          <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", alignItems: "end" }}>
            <Label>From<Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Label>
            <Label>To<Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Label>
            <Button type="submit" variant="primary" disabled={loading}>{loading ? "Loading..." : "Refresh"}</Button>
          </div>
          <fieldset style={{ border: 0, padding: 0, margin: "0.5rem 0 0" }}>
            <legend className="muted">Hospitals (none selected = all {hospitals.length} granted)</legend>
            {hospitals.map((h) => (
              <label key={h.id} style={{ marginRight: "1rem" }}>
                <input type="checkbox" checked={selected.includes(h.id)}
                  onChange={(e) => setSelected((prev) => (e.target.checked ? [...prev, h.id] : prev.filter((id) => id !== h.id)))} /> {h.name}
              </label>
            ))}
          </fieldset>
        </form>
        {error && <div className="login-error" role="alert">{error}</div>}

        {report && (
          <div style={{ overflowX: "auto" }}>
            <table className="ui-table" style={{ width: "100%" }}>
              <thead>
                <tr><th>Hospital</th><th>Patients</th><th>New</th><th>Appointments</th><th>Admissions</th><th>Invoices</th><th>Billed</th><th>Collected</th><th>Outstanding</th><th>Refunded</th></tr>
              </thead>
              <tbody>
                {report.hospitals.map((r) => (
                  <tr key={r.hospital_id}>
                    <td><strong>{r.name}</strong></td><td>{r.patients_total}</td><td>{r.patients_new}</td><td>{r.appointments}</td><td>{r.admissions}</td>
                    <td>{r.invoices}</td><td>{money(r.billed)}</td><td>{money(r.collected)}</td><td>{money(r.outstanding)}</td><td>{money(r.refunded)}</td>
                  </tr>
                ))}
                {report.hospitals.length === 0 && <tr><td colSpan={10} className="muted">No hospitals are granted to your account.</td></tr>}
              </tbody>
              {report.hospitals.length > 0 && (
                <tfoot>
                  <tr style={{ fontWeight: 700 }}>
                    <td>Total</td><td>{report.totals.patients_total}</td><td>{report.totals.patients_new}</td><td>{report.totals.appointments}</td><td>{report.totals.admissions}</td>
                    <td>{report.totals.invoices}</td><td>{money(report.totals.billed)}</td><td>{money(report.totals.collected)}</td><td>{money(report.totals.outstanding)}</td><td>{money(report.totals.refunded)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
            <p className="muted">Each hospital's records stay separate; totals are only a sum of the rows above for {report.from} – {report.to}.</p>
          </div>
        )}
      </div>
    </div>
  );
}
