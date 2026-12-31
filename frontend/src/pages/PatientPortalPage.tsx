import { useCallback, useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { PatientApiError, patientFetch } from "../lib/patientPortalApi";
import PrescriptionSheet from "../components/PrescriptionSheet";
import BrandLogo from "../components/BrandLogo";
import type { PrescriptionSheetOpts } from "../components/PrescriptionSheet";
import { downloadBlob, prescriptionSheetPdf } from "../lib/prescriptionPdf";
import type { BrandingConfig } from "../lib/branding";
import { copyText } from "../lib/copyText";
import { billInvoiceBodyHtml, billInvoiceCombinedHtml, billLines, BILL_INVOICE_CSS } from "../lib/billInvoicePrint";
import { printViaIframe } from "../lib/printViaIframe";

type HospitalRef = { hospital_id: number; hospital_name: string; hospital_code: string };
type Profile = { patient_login_id: string; must_change_password: boolean; hospitals: HospitalRef[]; active_hospital_id: number | null; session_ttl_seconds: number; patient_name?: string | null };
type RxSummary = { id: number; prescription_no?: string; date?: string; created_at?: string; doctor_name?: string; department?: string; status: string; status_label: string; is_current: boolean; diagnosis?: string };
type Medicine = { name: string; dosage?: string; frequency?: string; duration?: string; instructions?: string };
type RxDetail = RxSummary & {
  consultation_time?: string; visit_type?: string; lab_tests?: string; advice?: string; follow_up?: string;
  medicines: Medicine[]; patient: { patient_id?: string; name?: string; age?: number; gender?: string };
  doctor_qualification?: string | null; doctor_signature?: string | null;
  labs?: Record<string, string>;
};
type RxPayload = { hospital: Hospital; prescription: RxDetail; branding: BrandingConfig };
type Hospital = { id: number; name: string; title?: string; code?: string; footer?: string };
type PatientInfo = { patient_id: string; name?: string | null; dob?: string | null; age?: number | string | null; gender?: string | null; blood_group?: string | null; marital_status?: string | null; nationality?: string | null; phone?: string | null; email?: string | null; address?: string | null; allergies?: string | null; weight?: number | string | null; height?: number | string | null; emergency_name?: string | null; emergency_relation?: string | null; emergency_phone?: string | null };
type Dashboard = { profile: Profile; hospital: Hospital; patient?: PatientInfo | null; recent_prescriptions: RxSummary[]; recent_activity: { action: string; created_at: string }[]; notifications: { type: string; message: string; prescription_id: number }[] };
type Visibility = { sections: Record<string, boolean>; detail_fields: Record<string, boolean>; bill_options: Record<string, boolean> };
type PortalBill = { id: number; invoice_no: string; module: string; date: string; created_at?: string; total_amount: number; paid_amount: number; due_amount: number; payment_status?: string; items: { name: string; quantity: number; amount: number }[]; payments: { receipt_no?: string; payment_mode?: string; reference?: string; amount: number; created_at?: string }[]; [k: string]: any };
type BillsPayload = { hospital: Hospital; branding: BrandingConfig; bills: PortalBill[]; patient: { patient_id: string; name?: string; age?: number; gender?: string; phone?: string } | null };
const ALL_VISIBLE: Visibility = { sections: { prescriptions: true, bills: true, surveys: true, details: true, lab_reports: false, appointments: false, vitals: false, pharmacy: false, discharge: false }, detail_fields: {}, bill_options: {} };
type View = { name: "bills" } | { name: "dashboard" } | { name: "prescriptions" } | { name: "prescription"; id: number } | { name: "surveys" } | { name: "survey"; id: number } | { name: "account" } | { name: "records"; kind: string };

const fmtDate = (v?: string | null) => (v ? new Date(v).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) : "-");
const fmtTime = (v?: string | null) => (v ? new Date(v).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
const ACTIVITY: Record<string, string> = {
  login: "Signed in", logout: "Signed out", "prescription.view": "Viewed a prescription", "prescription.pdf": "Downloaded a prescription",
  "password.changed": "Changed password", "hospital.switch": "Switched hospital", "activation.completed": "Portal account created",
};
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

/** Patient Portal entry point: /patient (sign in + records), /patient/activate and /patient/reset (QR links). */
export default function PatientPortalPage() {
  const path = window.location.pathname.replace(/\/+$/, "");
  if (path === "/patient/activate") return <Shell><ActivatePage /></Shell>;
  if (path === "/patient/reset") return <Shell><ResetPage /></Shell>;
  return <PortalApp />;
}

function Shell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="pp-page">
      <div className={`pp-card${wide ? " pp-wide" : ""}`}>
        <div className="pp-brand"><BrandLogo className="pp-brand-logo" /><div><strong>HospAI</strong><small>Patient Portal</small></div></div>
        {children}
      </div>
    </div>
  );
}

function PasswordField({ label, value, onChange, autoComplete, id }: { label: string; value: string; onChange: (v: string) => void; autoComplete: string; id: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="pp-field">
      <label htmlFor={id}>{label}</label>
      <div className="pp-pw">
        <input id={id} type={show ? "text" : "password"} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} required />
        <button type="button" className="pp-link" onClick={() => setShow((s) => !s)} aria-pressed={show}>{show ? "Hide" : "Show"}</button>
      </div>
    </div>
  );
}

/** Copy button with a confirmation popup (and a clear message when the browser blocks copying). */
function CopyButton({ text, what, className = "pp-btn pp-ghost" }: { text: string; what: string; className?: string }) {
  const [popup, setPopup] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!popup) return;
    const id = window.setTimeout(() => setPopup(null), 2600);
    return () => window.clearTimeout(id);
  }, [popup]);
  const copy = async () => {
    const ok = await copyText(text);
    setPopup(ok ? { ok, text: `${what} copied` } : { ok, text: `Couldn't copy automatically. Please select the ${what} and copy it.` });
  };
  return (
    <>
      <button type="button" className={className} onClick={() => void copy()}>Copy {what}</button>
      {popup && <div className={`pp-toast${popup.ok ? "" : " pp-toast-bad"}`} role="status" aria-live="polite">{popup.ok ? "✓ " : ""}{popup.text}</div>}
    </>
  );
}

const PASSWORD_HINT = "At least 10 characters, with a letter and a number.";

// Captured once per page load. Rendering must not change the URL: React renders twice in development, and a second
// render that found the token already removed would wrongly report "link not valid".
let capturedLinkToken: string | null = null;

/** Reads the one-time token from the URL fragment, then (after render) removes it from the address bar and history. */
function useLinkToken(): string {
  if (capturedLinkToken === null) {
    const match = /(?:^#|&)t=([A-Za-z0-9_-]+)/.exec(window.location.hash);
    capturedLinkToken = match ? match[1] : "";
  }
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
  }, []);
  return capturedLinkToken;
}

// ------------------------------------------------------------------ activation --

function ActivatePage() {
  const token = useLinkToken();
  const [hospital, setHospital] = useState<string | null>(null);
  const [state, setState] = useState<"checking" | "ready" | "invalid" | "done">("checking");
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loginId, setLoginId] = useState("");
  const [terms, setTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  useEffect(() => {
    if (!token) { setState("invalid"); return; }
    patientFetch<{ purpose: string; hospital_name: string }>("/activation/inspect", { method: "POST", body: { token } })
      .then((r) => { setHospital(r.hospital_name); setState("ready"); })
      .catch((e) => { setError(errText(e)); setState("invalid"); });
  }, [token]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (mode === "new") {
        const r = await patientFetch<{ patient_login_id: string }>("/activation/complete", { method: "POST", body: { token, password, confirm_password: confirm, accept_terms: terms } });
        setCreated(r.patient_login_id);
      } else {
        await patientFetch("/activation/link", { method: "POST", body: { token, login_id: loginId, password, accept_terms: terms } });
        setCreated(loginId.trim().toUpperCase());
      }
      setPassword(""); setConfirm("");
      setState("done");
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };

  if (state === "checking") return <p className="muted">Checking your activation link…</p>;
  if (state === "invalid") return (
    <>
      <h1>Link not valid</h1>
      <p className="pp-error" role="alert">{error || "This activation link is invalid, expired or already used."}</p>
      <p className="muted">QR codes work once and expire after a few minutes. Please ask the hospital reception to generate a new one.</p>
    </>
  );
  if (state === "done") return (
    <>
      <h1>{mode === "new" ? "Your account is ready" : "Hospital added to your account"}</h1>
      {mode === "new" && <>
        <p>Your <strong>Patient Login ID</strong> is:</p>
        <div className="pp-loginid" aria-live="polite">{created}</div>
        <CopyButton text={created || ""} what="Patient ID" />
        <p className="muted">Write it down. You need this ID and the password you just chose to sign in.</p>
      </>}
      <a className="pp-btn pp-primary" href="/patient">Go to sign in</a>
    </>
  );
  return (
    <form onSubmit={submit} className="pp-form">
      <h1>Activate your portal</h1>
      <p>Hospital: <strong>{hospital}</strong></p>
      <div className="pp-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={mode === "new"} onClick={() => setMode("new")}>New to HospAI</button>
        <button type="button" role="tab" aria-selected={mode === "existing"} onClick={() => setMode("existing")}>I already have a Patient ID</button>
      </div>
      {mode === "existing" && (
        <div className="pp-field"><label htmlFor="pp-lid">Your existing Patient Login ID</label>
          <input id="pp-lid" value={loginId} onChange={(e) => setLoginId(e.target.value)} autoComplete="username" required /></div>
      )}
      <PasswordField id="pp-pw1" label={mode === "new" ? "Create a password" : "Your current password"} value={password} onChange={setPassword} autoComplete={mode === "new" ? "new-password" : "current-password"} />
      {mode === "new" && <><PasswordField id="pp-pw2" label="Confirm password" value={confirm} onChange={setConfirm} autoComplete="new-password" /><p className="muted">{PASSWORD_HINT}</p></>}
      <label className="pp-check">
        <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
        <span>I accept the Patient Portal terms and privacy notice. My hospital will share my prescriptions with me here, and I understand access is read-only.</span>
      </label>
      {error && <p className="pp-error" role="alert">{error}</p>}
      <button className="pp-btn pp-primary" disabled={busy || !terms}>{busy ? "Please wait…" : mode === "new" ? "Create account" : "Add this hospital"}</button>
    </form>
  );
}

function ResetPage() {
  const token = useLinkToken();
  const [hospital, setHospital] = useState<string | null>(null);
  const [state, setState] = useState<"checking" | "ready" | "invalid" | "done">("checking");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) { setState("invalid"); return; }
    patientFetch<{ hospital_name: string }>("/reset/inspect", { method: "POST", body: { token } })
      .then((r) => { setHospital(r.hospital_name); setState("ready"); })
      .catch((e) => { setError(errText(e)); setState("invalid"); });
  }, [token]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await patientFetch("/reset/complete", { method: "POST", body: { token, password, confirm_password: confirm } });
      setPassword(""); setConfirm(""); setState("done");
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };

  if (state === "checking") return <p className="muted">Checking your link…</p>;
  if (state === "invalid") return <><h1>Link not valid</h1><p className="pp-error" role="alert">{error || "This reset link is invalid, expired or already used."}</p><p className="muted">Ask the hospital to generate a new reset QR code.</p></>;
  if (state === "done") return <><h1>Password changed</h1><p>All your other sessions were signed out.</p><a className="pp-btn pp-primary" href="/patient">Go to sign in</a></>;
  return (
    <form onSubmit={submit} className="pp-form">
      <h1>Choose a new password</h1>
      <p>Hospital: <strong>{hospital}</strong></p>
      <PasswordField id="pp-r1" label="New password" value={password} onChange={setPassword} autoComplete="new-password" />
      <PasswordField id="pp-r2" label="Confirm new password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
      <p className="muted">{PASSWORD_HINT}</p>
      {error && <p className="pp-error" role="alert">{error}</p>}
      <button className="pp-btn pp-primary" disabled={busy}>{busy ? "Please wait…" : "Set new password"}</button>
    </form>
  );
}

// ------------------------------------------------------------------- sign in --

type PatientChoice = {
  account_id: number;
  patient_login_id: string;
  patient_name?: string | null;
  uhid: string;
  hospital_name?: string | null;
  age?: number | null;
  gender?: string | null;
};
type LoginResponse = Profile | { choose_patient: true; selection_token: string; patients: PatientChoice[] };

function LoginForm({ onSignedIn, notice }: { onSignedIn: (p: Profile) => void; notice?: string | null }) {
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [help, setHelp] = useState<"" | "forgot" | "activate">("");
  const [selection, setSelection] = useState<{ token: string; patients: PatientChoice[] } | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const res = await patientFetch<LoginResponse>("/auth/login", { method: "POST", body: { login_id: loginId, password } });
      if ("choose_patient" in res && res.choose_patient) {
        setSelection({ token: res.selection_token, patients: res.patients });
        setSelectedAccountId(res.patients[0]?.account_id ?? null);
        setPassword("");
        return;
      }
      setPassword("");
      onSignedIn(res as Profile);
    } catch (err) {
      setError(err instanceof PatientApiError && err.status === 0 ? err.message : errText(err));
    } finally { setBusy(false); }
  };

  const confirmPatient = async (e: FormEvent) => {
    e.preventDefault();
    if (!selection || selectedAccountId == null) return;
    setBusy(true); setError(null);
    try {
      const p = await patientFetch<Profile>("/auth/select-patient", {
        method: "POST",
        body: { selection_token: selection.token, account_id: selectedAccountId },
      });
      onSignedIn(p);
    } catch (err) {
      setError(err instanceof PatientApiError && err.status === 0 ? err.message : errText(err));
    } finally { setBusy(false); }
  };

  if (selection) {
    return (
      <Shell>
        <form onSubmit={confirmPatient} className="pp-form">
          <h1>Choose patient</h1>
          <p className="muted">Multiple patients are registered with this mobile number. Select the patient you want to view:</p>
          <div className="pp-choices" role="radiogroup" aria-label="Select patient">
            {selection.patients.map((pt) => {
              const meta = [
                pt.uhid,
                pt.age != null ? `${pt.age} yrs` : null,
                pt.gender || null,
                pt.hospital_name || null,
              ].filter(Boolean).join(" · ");
              return (
                <label key={pt.account_id} className={`pp-choice${selectedAccountId === pt.account_id ? " pp-choice-active" : ""}`}>
                  <input
                    type="radio"
                    name="patient_choice"
                    value={pt.account_id}
                    checked={selectedAccountId === pt.account_id}
                    onChange={() => setSelectedAccountId(pt.account_id)}
                  />
                  <div>
                    <strong>{pt.patient_name || pt.uhid}</strong>
                    <small className="muted">{meta}</small>
                  </div>
                </label>
              );
            })}
          </div>
          {error && <p className="pp-error" role="alert">{error}</p>}
          <button className="pp-btn pp-primary" disabled={busy || selectedAccountId == null}>
            {busy ? "Opening…" : "Continue"}
          </button>
          <button type="button" className="pp-btn pp-ghost" onClick={() => { setSelection(null); setError(null); }} disabled={busy}>
            Back to sign in
          </button>
        </form>
      </Shell>
    );
  }

  return (
    <Shell>
      <form onSubmit={submit} className="pp-form">
        <h1>Sign in</h1>
        {notice && <p className="pp-info" role="status">{notice}</p>}
        <div className="pp-field"><label htmlFor="pp-login">Patient ID / Mobile Number</label>
          <input id="pp-login" value={loginId} onChange={(e) => setLoginId(e.target.value)} autoComplete="username" placeholder="UHID or Mobile Number" required /></div>
        <PasswordField id="pp-pass" label="Password" value={password} onChange={setPassword} autoComplete="current-password" />
        {error && <p className="pp-error" role="alert">{error}</p>}
        <button className="pp-btn pp-primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <div className="pp-help">
          <button type="button" className="pp-link" onClick={() => setHelp(help === "forgot" ? "" : "forgot")}>Forgot password?</button>
          <button type="button" className="pp-link" onClick={() => setHelp(help === "activate" ? "" : "activate")}>Account activation help</button>
        </div>
        {help === "forgot" && <p className="pp-info">Please contact your hospital's reception. After they verify your identity they will show you a QR code to scan, where you can choose a new password.</p>}
        {help === "activate" && <p className="pp-info">Ask your hospital's reception to activate the Patient Portal for you. They will show a QR code. Scan it with your phone camera to create your Patient Login ID and password. Codes work once and expire after about 15 minutes.</p>}
      </form>
    </Shell>
  );
}

// --------------------------------------------------------------------- portal --

function PortalApp() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [checking, setChecking] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<View>({ name: "dashboard" });
  const [visibility, setVisibility] = useState<Visibility>(ALL_VISIBLE);

  useEffect(() => {
    patientFetch<Profile>("/me").then(setProfile).catch(() => setProfile(null)).finally(() => setChecking(false));
  }, []);

  const expired = useCallback(() => { setProfile(null); setNotice("Your session ended. Please sign in again."); }, []);
  const signOut = async () => {
    try { await patientFetch("/auth/logout", { method: "POST" }); } catch { /* the cookie is cleared by the server when reachable */ }
    setProfile(null); setView({ name: "dashboard" }); setNotice(null);
  };

  const activeHospitalId = profile?.active_hospital_id ?? null;
  useEffect(() => {
    if (!profile) return;
    patientFetch<{ visibility: Visibility }>("/visibility").then((r) => setVisibility(r.visibility)).catch(() => setVisibility(ALL_VISIBLE));
  }, [profile?.patient_login_id, activeHospitalId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (checking) return <Shell><p className="muted">Loading…</p></Shell>;
  if (!profile) return <LoginForm notice={notice} onSignedIn={(p) => { setNotice(null); setProfile(p); setView({ name: "dashboard" }); }} />;

  const switchHospital = async (hospitalId: number) => {
    try {
      await patientFetch("/switch-hospital", { method: "POST", body: { hospital_id: hospitalId } });
      setProfile({ ...profile, active_hospital_id: hospitalId });
      setView({ name: "prescriptions" });
    } catch (e) { if (e instanceof PatientApiError && e.status === 401) expired(); }
  };

  const activeHospital = profile.hospitals.find((h) => h.hospital_id === profile.active_hospital_id) || profile.hospitals[0];
  // Care journey first (visits -> vitals -> prescriptions -> tests -> medicines -> stays), then money and feedback, then the account.
  const recordTab = (k: string) => RECORD_NAV.filter(([key]) => key === k && visibility.sections[k]).map(([key, label]) => [`records:${key}` as any, label] as [View["name"], string]);
  const nav: [View["name"], string][] = [
    ["dashboard", "Dashboard"],
    ...recordTab("appointments"),
    ...recordTab("vitals"),
    ...(visibility.sections.prescriptions ? [["prescriptions", "My Prescriptions"] as [View["name"], string]] : []),
    ...recordTab("lab_reports"),
    ...recordTab("pharmacy"),
    ...recordTab("discharge"),
    ...(visibility.sections.bills ? [["bills", "My Bills"] as [View["name"], string]] : []),
    ...(visibility.sections.surveys ? [["surveys", "Surveys"] as [View["name"], string]] : []),
    ["account", "Account"],
  ];
  const hiddenView = (view.name === "prescriptions" || view.name === "prescription") ? !visibility.sections.prescriptions
    : view.name === "bills" ? !visibility.sections.bills
    : (view.name === "surveys" || view.name === "survey") ? !visibility.sections.surveys
    : view.name === "records" ? !visibility.sections[view.kind] : false;
  return (
    <div className="pp-app">
      <header className="pp-top">
        <div className="pp-brand"><BrandLogo className="pp-brand-logo" /><div><strong>{activeHospital?.hospital_name || "HospAI"}</strong><small>Patient Portal</small></div></div>
        {profile.hospitals.length > 0 && (
          <label className="pp-hospital">
            <span>Hospital</span>
            <select value={profile.active_hospital_id ?? ""} onChange={(e) => void switchHospital(Number(e.target.value))} aria-label="Select hospital">
              {profile.hospitals.map((h) => <option key={h.hospital_id} value={h.hospital_id}>{h.hospital_name}</option>)}
            </select>
          </label>
        )}
        <button className="pp-btn pp-ghost" onClick={() => void signOut()}>Sign out</button>
      </header>
      <nav className="pp-nav" aria-label="Patient portal">
        {nav.map(([name, label]) => (
          <button key={name} aria-current={(view.name === "records" && name === (`records:${view.kind}` as any)) || view.name === name || (name === "prescriptions" && view.name === "prescription") || (name === "surveys" && view.name === "survey") ? "page" : undefined} onClick={() => setView((String(name).startsWith("records:") ? { name: "records", kind: String(name).slice(8) } : { name }) as View)}>{label}</button>
        ))}
      </nav>
      <main className="pp-main">
        {profile.must_change_password && <p className="pp-error" role="alert">You must change your password before you can view your records.</p>}
        {profile.hospitals.length === 0 && view.name !== "account" ? (
          <section className="pp-panel"><h2>No hospital access yet</h2><p>Your account is not linked to any hospital right now. Please contact your hospital to have access activated.</p></section>
        ) : hiddenView ? (
          <section className="pp-panel"><h2>Not available</h2><p>Your hospital has not enabled this section in the Patient Portal.</p></section>
        ) : view.name === "records" ? <RecordsView key={`${profile.active_hospital_id}-${view.kind}`} kind={view.kind} onExpired={expired} />
          : view.name === "bills" ? <BillsView key={profile.active_hospital_id} onExpired={expired} />
          : view.name === "dashboard" ? <DashboardView key={`${profile.active_hospital_id}-${JSON.stringify(visibility.sections)}`} visibility={visibility} onOpen={(id) => setView({ name: "prescription", id })} onList={() => setView({ name: "prescriptions" })} onExpired={expired} />
          : view.name === "prescriptions" ? <PrescriptionList key={profile.active_hospital_id} onOpen={(id) => setView({ name: "prescription", id })} onExpired={expired} />
          : view.name === "prescription" ? <PrescriptionView key={`${profile.active_hospital_id}-${view.id}`} id={view.id} onBack={() => setView({ name: "prescriptions" })} onExpired={expired} />
          : view.name === "surveys" ? <SurveyList key={profile.active_hospital_id} onOpen={(id) => setView({ name: "survey", id })} onExpired={expired} />
          : view.name === "survey" ? <SurveyForm key={`${profile.active_hospital_id}-${view.id}`} id={view.id} onDone={() => setView({ name: "surveys" })} onExpired={expired} />
          : <AccountView profile={profile} onExpired={expired} />}
      </main>
    </div>
  );
}

function useLoad<T>(path: string, onExpired: () => void) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    patientFetch<T>(path).then((d) => live && setData(d)).catch((e) => {
      if (!live) return;
      if (e instanceof PatientApiError && e.status === 401) onExpired(); else setError(errText(e));
    });
    return () => { live = false; };
  }, [path, onExpired]);
  return { data, error };
}

/** Maps the portal's prescription record onto the doctor's A4 sheet, so patients see (and download) the same layout. */
function sheetProps(rx: RxDetail): PrescriptionSheetOpts {
  const when = rx.created_at ? new Date(rx.created_at) : null;
  const day = (rx.date || rx.created_at || "").slice(0, 10);
  const time = when ? when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "";
  return {
    patientName: rx.patient.name || "", patientUhid: rx.patient.patient_id || "",
    dateTimeText: [day, time].filter(Boolean).join(" • ") || "-", tokenText: "OPD Visit",
    ageGenderText: `${rx.patient.age != null ? `${rx.patient.age} Years` : "—"} / ${rx.patient.gender || "—"}`,
    doctorName: rx.doctor_name || "", department: rx.department || "", diagnosis: rx.diagnosis || "Under Evaluation",
    labs: rx.labs, labTests: rx.lab_tests, advice: rx.advice, followUpDate: rx.follow_up ? String(rx.follow_up).slice(0, 10) : undefined,
    medicines: rx.medicines.map((m) => ({ medicine_name: m.name, dosage: m.dosage, frequency: m.frequency, duration: m.duration, instructions: m.instructions })),
  };
}
const usableBrand = (b?: BrandingConfig | null) => (b && b.configured ? b : null);

async function downloadRxPdf(id: number, prescriptionNo?: string | null): Promise<void> {
  // Render the very sheet the patient sees on screen (the doctor's A4 layout) into the PDF.
  const detailRes = await fetch(`/api/patient-portal/prescriptions/${id}`, { credentials: "same-origin" });
  if (detailRes.status === 401) throw new PatientApiError("Session expired", 401);
  if (detailRes.ok) {
    try {
      const data = (await detailRes.json()) as RxPayload;
      const blob = await prescriptionSheetPdf(sheetProps(data.prescription), usableBrand(data.branding));
      const safe = (data.prescription.prescription_no || String(id)).replace(/[/\\]/g, "-");
      downloadBlob(blob, `prescription-${safe}.pdf`);
      return;
    } catch { /* fall back to the server-generated PDF below */ }
  }
  const res = await fetch(`/api/patient-portal/prescriptions/${id}/pdf`, { credentials: "same-origin" });
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try {
      const body = await res.json();
      msg = body?.detail || body?.error || msg;
    } catch { /* non-JSON error body */ }
    throw new PatientApiError(typeof msg === "string" ? msg : JSON.stringify(msg), res.status);
  }
  const blob = await res.blob();
  if (!blob.size) throw new Error("Downloaded PDF is empty.");
  const safeNo = (prescriptionNo || String(id)).replace(/[/\\]/g, "-");
  downloadBlob(blob, `prescription-${safeNo}.pdf`);
}

function StatusBadge({ rx }: { rx: RxSummary }) {
  return <span className={`pp-badge ${rx.is_current ? "pp-ok" : "pp-bad"}`}>{rx.is_current ? rx.status_label : "Cancelled"}</span>;
}

function RxCard({ rx, onOpen, hospital, onExpired }: { rx: RxSummary; onOpen: (id: number) => void; hospital?: string; onExpired: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const download = async () => {
    setBusy(true); setError(null);
    try { await downloadRxPdf(rx.id, rx.prescription_no); }
    catch (e) { if (e instanceof PatientApiError && e.status === 401) onExpired(); else setError(errText(e)); }
    finally { setBusy(false); }
  };
  return (
    <article className={`pp-rx${rx.is_current ? "" : " pp-rx-off"}`}>
      <div className="pp-rx-main">
        <div><strong>{fmtDate(rx.date)}</strong> <StatusBadge rx={rx} /></div>
        <div>{rx.doctor_name ? `Dr. ${rx.doctor_name.replace(/^dr\.?\s*/i, "")}` : "Doctor not recorded"}{rx.department ? ` · ${rx.department}` : ""}</div>
        <div className="muted">{[hospital, rx.prescription_no].filter(Boolean).join(" · ")}</div>
        {error && <div className="pp-error" role="alert">{error}</div>}
      </div>
      <div className="pp-rx-actions">
        <button className="pp-btn pp-secondary" onClick={() => onOpen(rx.id)}>View</button>
        <button className="pp-btn pp-ghost" onClick={() => void download()} disabled={busy}>{busy ? "…" : "Download PDF"}</button>
      </div>
    </article>
  );
}

function DashboardView({ onOpen, onList, onExpired, visibility }: { onOpen: (id: number) => void; onList: () => void; onExpired: () => void; visibility: Visibility }) {
  const { data, error } = useLoad<Dashboard>("/dashboard", onExpired);
  if (error) return <p className="pp-error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const hospitalName = data.hospital.title || data.hospital.name;
  return (
    <>
      <section className="pp-panel pp-hello">
        <div><h1>Welcome{data.profile.patient_name ? `, ${data.profile.patient_name}` : ""}</h1>
          <p className="muted">Patient Login ID <span className="pp-mono">{data.profile.patient_login_id}</span></p></div>
        <div className="pp-hosps"><span className="muted">Your hospitals</span>
          <div>{data.profile.hospitals.map((h) => <span key={h.hospital_id} className={`pp-chip${h.hospital_id === data.profile.active_hospital_id ? " pp-active" : ""}`}>{h.hospital_name}</span>)}</div></div>
      </section>
      {data.patient && <PatientDetails p={data.patient} />}
      {visibility.sections.prescriptions && data.notifications.length > 0 && (
        <section className="pp-panel"><h2>Notifications</h2>
          <ul className="pp-list">{data.notifications.map((n, i) => <li key={i}><button className="pp-link" onClick={() => onOpen(n.prescription_id)}>{n.message}</button></li>)}</ul></section>
      )}
      {visibility.sections.prescriptions && <section className="pp-panel">
        <div className="pp-row"><h2>Recent prescriptions</h2><button className="pp-link" onClick={onList}>See all</button></div>
        {data.recent_prescriptions.length === 0 ? <p className="muted">No prescriptions from {hospitalName} yet.</p>
          : data.recent_prescriptions.map((rx) => <RxCard key={rx.id} rx={rx} hospital={hospitalName} onOpen={onOpen} onExpired={onExpired} />)}
      </section>}
      <section className="pp-panel"><h2>Recent activity</h2>
        {data.recent_activity.length === 0 ? <p className="muted">Nothing yet.</p>
          : <ul className="pp-list">{data.recent_activity.map((a, i) => <li key={i}>{ACTIVITY[a.action] || a.action}<span className="muted"> · {fmtTime(a.created_at)}</span></li>)}</ul>}
      </section>
    </>
  );
}

function PatientDetails({ p }: { p: PatientInfo }) {
  const val = (v?: string | number | null) => (v === null || v === undefined ? "" : String(v).trim());
  const ageGender = [p.age ? `${p.age} yrs` : "", p.gender || ""].filter(Boolean).join(" · ");
  const body = [p.weight ? `${p.weight} kg` : "", p.height ? `${p.height} cm` : ""].filter(Boolean).join(" · ");
  const emergency = [p.emergency_name, p.emergency_relation ? `(${p.emergency_relation})` : "", p.emergency_phone].filter(Boolean).join(" ");
  const rows: [string, string][] = [
    ["Patient ID (UHID)", val(p.patient_id)], ["Name", val(p.name)], ["Age / Gender", val(ageGender)],
    ["Date of birth", p.dob ? fmtDate(p.dob) : ""], ["Blood group", val(p.blood_group)], ["Weight / Height", val(body)],
    ["Mobile", val(p.phone)], ["Email", val(p.email)], ["Marital status", val(p.marital_status)],
    ["Nationality", val(p.nationality)], ["Allergies", val(p.allergies)], ["Emergency contact", val(emergency)],
  ];
  return (
    <section className="pp-panel">
      <h2 style={{ marginTop: 0 }}>My details</h2>
      <dl className="pp-details">
        {rows.filter(([, v]) => v !== "").map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        {val(p.address) !== "" && <div className="pp-details-wide"><dt>Address</dt><dd>{val(p.address)}</dd></div>}
      </dl>
      <p className="muted" style={{ marginTop: 10, fontSize: 13 }}>Something not right? Please ask the hospital front desk to update your details.</p>
    </section>
  );
}

function PrescriptionList({ onOpen, onExpired }: { onOpen: (id: number) => void; onExpired: () => void }) {
  const { data, error } = useLoad<{ hospital: Hospital; prescriptions: RxSummary[] }>("/prescriptions", onExpired);
  if (error) return <p className="pp-error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const name = data.hospital.title || data.hospital.name;
  return (
    <section className="pp-panel">
      <h1>My Prescriptions</h1>
      <p className="muted">From {name}. These are read-only copies; only your doctor can change a prescription.</p>
      {data.prescriptions.length === 0 ? <p>No prescriptions yet.</p> : data.prescriptions.map((rx) => <RxCard key={rx.id} rx={rx} hospital={name} onOpen={onOpen} onExpired={onExpired} />)}
    </section>
  );
}

function PrescriptionView({ id, onBack, onExpired }: { id: number; onBack: () => void; onExpired: () => void }) {
  const { data, error } = useLoad<RxPayload>(`/prescriptions/${id}`, onExpired);
  const [busy, setBusy] = useState(false);
  const [dlError, setDlError] = useState<string | null>(null);
  if (error) return <><button className="pp-link" onClick={onBack}>← Back</button><p className="pp-error" role="alert">{error}</p></>;
  if (!data) return <p className="muted">Loading…</p>;
  const rx = data.prescription;
  const download = async () => {
    setBusy(true); setDlError(null);
    try {
      await downloadRxPdf(rx.id, rx.prescription_no);
    } catch (e) {
      if (e instanceof PatientApiError && e.status === 401) onExpired();
      else setDlError(errText(e));
    } finally { setBusy(false); }
  };
  return (
    <section className="pp-panel pp-rx-detail">
      <button className="pp-link" onClick={onBack}>← My prescriptions</button>
      {!rx.is_current && <p className="pp-error" role="alert"><strong>This prescription was cancelled by the doctor and is not valid.</strong> It is kept here only as a record.</p>}
      <div className="pp-sheet-wrap"><PrescriptionSheet brand={usableBrand(data.branding)} {...sheetProps(rx)} /></div>
      {dlError && <p className="pp-error" role="alert">{dlError}</p>}
      <div className="pp-actions"><button className="pp-btn pp-primary" onClick={() => void download()} disabled={busy}>{busy ? "Preparing…" : "Download PDF"}</button></div>
    </section>
  );
}

function AccountView({ profile, onExpired }: { profile: Profile; onExpired: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const change = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      await patientFetch("/auth/change-password", { method: "POST", body: { current_password: current, new_password: next, confirm_password: confirm } });
      setCurrent(""); setNext(""); setConfirm("");
      setMsg({ ok: true, text: "Password changed. Your other devices were signed out." });
    } catch (err) {
      if (err instanceof PatientApiError && err.status === 401) onExpired(); else setMsg({ ok: false, text: errText(err) });
    } finally { setBusy(false); }
  };
  const signOutOthers = async () => {
    try { const r = await patientFetch<{ revoked: number }>("/sessions/revoke-others", { method: "POST" }); setMsg({ ok: true, text: `Signed out of ${r.revoked} other device(s).` }); }
    catch (err) { if (err instanceof PatientApiError && err.status === 401) onExpired(); else setMsg({ ok: false, text: errText(err) }); }
  };

  return (
    <>
      <section className="pp-panel"><h1>Account</h1>
        <dl className="pp-dl"><div><dt>Patient Login ID</dt><dd><span className="pp-mono">{profile.patient_login_id}</span> <CopyButton text={profile.patient_login_id} what="Patient ID" className="pp-link" /></dd></div>
          <div><dt>Hospitals with access</dt><dd>{profile.hospitals.length ? profile.hospitals.map((h) => h.hospital_name).join(", ") : "None"}</dd></div></dl>
        <p className="muted">To add another hospital or to remove access, please contact that hospital.</p>
      </section>
      <section className="pp-panel">
        <h2>Change password</h2>
        <form onSubmit={change} className="pp-form">
          <PasswordField id="pp-c0" label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" />
          <PasswordField id="pp-c1" label="New password" value={next} onChange={setNext} autoComplete="new-password" />
          <PasswordField id="pp-c2" label="Confirm new password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          <p className="muted">{PASSWORD_HINT}</p>
          {msg && <p className={msg.ok ? "pp-info" : "pp-error"} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
          <div className="pp-actions"><button className="pp-btn pp-primary" disabled={busy}>{busy ? "Saving…" : "Change password"}</button>
            <button type="button" className="pp-btn pp-ghost" onClick={() => void signOutOthers()}>Sign out other devices</button></div>
        </form>
      </section>
    </>
  );
}


// ------------------------------------------------------------- surveys --

type SurveySummary = { id: number; survey_name: string; survey_type?: string; status: string; doctor_name?: string; department?: string; created_at?: string; completed_at?: string; overall_rating?: number | null };
type SurveyQuestion = { id: number; question_text: string; question_type: "RATING" | "SINGLE_CHOICE" | "MULTI_CHOICE" | "YES_NO" | "TEXT" | string; options: string[]; is_required: boolean };
type SurveyDetail = { id: number; survey_name: string; description?: string | null; doctor_name?: string; department?: string; questions: SurveyQuestion[] };
type SurveyAnswer = { rating_value?: number; answer_text?: string; answer_options?: string[] };

function SurveyList({ onOpen, onExpired }: { onOpen: (id: number) => void; onExpired: () => void }) {
  const { data, error } = useLoad<{ surveys: SurveySummary[] }>("/surveys", onExpired);
  if (error) return <p className="pp-error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const open = data.surveys.filter((s) => s.status !== "COMPLETED");
  const done = data.surveys.filter((s) => s.status === "COMPLETED");
  return (
    <section className="pp-panel">
      <div className="pp-sv-head">
        <h1>Surveys</h1>
        <p className="muted">Your hospital would like your feedback. It takes about a minute.</p>
      </div>
      <h2>Waiting for your feedback ({open.length})</h2>
      {open.length === 0 ? <p className="muted">No surveys waiting. Thank you!</p> : open.map((s) => (
        <div key={s.id} className="pp-sv-item">
          <div><strong>{s.survey_name}</strong><small>{[s.doctor_name, s.department].filter(Boolean).join(" · ") || "Hospital visit"} · {fmtDate(s.created_at)}</small></div>
          <button className="pp-btn pp-primary" onClick={() => onOpen(s.id)}>Answer survey</button>
        </div>
      ))}
      {done.length > 0 && <h2>Answered ({done.length})</h2>}
      {done.map((s) => (
        <div key={s.id} className="pp-sv-item">
          <div><strong>{s.survey_name}</strong><small>Answered {fmtDate(s.completed_at)}{s.overall_rating ? ` · You rated ${s.overall_rating}/5` : ""}</small></div>
          <span className="pp-sv-done">Completed</span>
        </div>
      ))}
    </section>
  );
}

const RATING_WORDS = ["", "Poor", "Fair", "Good", "Very good", "Excellent"];

function RatingStars({ value, onChange, label }: { value?: number; onChange: (n: number) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="pp-sv-stars">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} of 5`} onClick={() => onChange(n)}
          className={`pp-sv-star${value && n <= value ? " on" : ""}`}>★</button>
      ))}
      {value ? <span className="pp-sv-rate-label">{RATING_WORDS[value]}</span> : null}
    </div>
  );
}

function SurveyForm({ id, onDone, onExpired }: { id: number; onDone: () => void; onExpired: () => void }) {
  const { data, error } = useLoad<{ survey: SurveyDetail }>(`/surveys/${id}`, onExpired);
  const [answers, setAnswers] = useState<Record<number, SurveyAnswer>>({});
  const [overall, setOverall] = useState<number | undefined>();
  const [comments, setComments] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [thanks, setThanks] = useState(false);
  if (thanks) return (
    <section className="pp-panel pp-sv-thanks">
      <div className="pp-sv-tick" aria-hidden="true">✓</div>
      <h1>Thank you!</h1>
      <p className="muted">Your feedback has been sent to the hospital.</p>
      <button className="pp-btn pp-primary" onClick={onDone}>Back to surveys</button>
    </section>
  );
  if (error) return <><button className="pp-link" onClick={onDone}>← Back</button><p className="pp-error" role="alert">{error}</p></>;
  if (!data) return <p className="muted">Loading…</p>;
  const survey = data.survey;
  const set = (qid: number, patch: SurveyAnswer) => setAnswers((prev) => ({ ...prev, [qid]: { ...prev[qid], ...patch } }));
  const isAnswered = (q: SurveyQuestion) => { const a = answers[q.id]; return !!a && (a.rating_value != null || !!a.answer_text?.trim() || !!a.answer_options?.length); };
  const required = survey.questions.filter((q) => q.is_required);
  const doneCount = required.filter(isAnswered).length + (overall ? 1 : 0);
  const totalCount = required.length + 1;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!overall) { setFormError("Please give an overall rating."); return; }
    const missing = survey.questions.findIndex((q) => q.is_required && !isAnswered(q));
    if (missing >= 0) { setFormError(`Please answer question ${missing + 1}.`); return; }
    setBusy(true);
    try {
      await patientFetch(`/surveys/${id}/respond`, { method: "POST", body: {
        overall_rating: overall, comments: comments.trim() || undefined,
        answers: survey.questions.map((q) => ({ question_id: q.id, ...answers[q.id] })),
      } });
      setThanks(true);
    } catch (err) {
      if (err instanceof PatientApiError && err.status === 401) onExpired(); else setFormError(errText(err));
    } finally { setBusy(false); }
  };
  return (
    <section className="pp-panel">
      <div className="pp-sv-head">
        <button type="button" className="pp-link" onClick={onDone} style={{ alignSelf: "flex-start" }}>← Back to surveys</button>
        <h1>{survey.survey_name}</h1>
        {survey.description && <p className="muted">{survey.description}</p>}
        {(survey.doctor_name || survey.department) && (
          <div className="pp-sv-meta">
            {survey.doctor_name && <span className="pp-sv-chip">Dr. {survey.doctor_name}</span>}
            {survey.department && <span className="pp-sv-chip">{survey.department}</span>}
          </div>
        )}
      </div>
      <form onSubmit={submit} className="pp-sv-form" noValidate>
        <fieldset className="pp-sv-q pp-sv-q--hero">
          <legend>Overall, how was your experience?<span className="pp-sv-req" aria-hidden="true">*</span></legend>
          <RatingStars value={overall} onChange={setOverall} label="Overall rating" />
        </fieldset>
        {survey.questions.map((q, i) => {
          const a = answers[q.id] || {};
          const opts = q.question_type === "YES_NO" && q.options.length === 0 ? ["Yes", "No"] : q.options;
          const compact = q.question_type === "YES_NO";
          return (
            <fieldset key={q.id} className="pp-sv-q">
              <legend><span className="pp-sv-num">{i + 1}</span><span>{q.question_text}{q.is_required && <span className="pp-sv-req" aria-hidden="true">*</span>}</span></legend>
              {q.question_type === "RATING" ? <RatingStars value={a.rating_value} onChange={(n) => set(q.id, { rating_value: n })} label={q.question_text} />
                : q.question_type === "MULTI_CHOICE" ? (
                  <div className="pp-sv-opts">{opts.map((o) => (
                    <label key={o} className="pp-sv-opt">
                      <input type="checkbox" checked={(a.answer_options || []).includes(o)}
                        onChange={(e) => set(q.id, { answer_options: e.target.checked ? [...(a.answer_options || []), o] : (a.answer_options || []).filter((x) => x !== o) })} />
                      <span>{o}</span>
                    </label>))}</div>)
                : q.question_type === "SINGLE_CHOICE" || q.question_type === "YES_NO" ? (
                  <div className={`pp-sv-opts${compact ? " pp-sv-opts--row" : ""}`}>{opts.map((o) => (
                    <label key={o} className="pp-sv-opt">
                      <input type="radio" name={`q${q.id}`} checked={a.answer_text === o} onChange={() => set(q.id, { answer_text: o })} />
                      <span>{o}</span>
                    </label>))}</div>)
                : <textarea rows={3} maxLength={2000} placeholder="Type your answer here" value={a.answer_text || ""} onChange={(e) => set(q.id, { answer_text: e.target.value })} />}
            </fieldset>
          );
        })}
        <fieldset className="pp-sv-q">
          <legend><span>Anything else you would like to tell us? <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></span></legend>
          <textarea rows={3} maxLength={2000} placeholder="Your comments" value={comments} onChange={(e) => setComments(e.target.value)} aria-label="Additional comments" />
        </fieldset>
        <div className="pp-sv-actions">
          <div className="pp-sv-progress">{doneCount} of {totalCount} required answered</div>
          <div className="pp-sv-bar" aria-hidden="true"><span style={{ width: `${Math.round((doneCount / totalCount) * 100)}%` }} /></div>
          {formError && <p className="pp-error" role="alert">{formError}</p>}
          <button className="pp-btn pp-primary" type="submit" disabled={busy}>{busy ? "Sending…" : "Submit feedback"}</button>
        </div>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------- bills --

const rupees = (n: number) => `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Letterhead (logo + title) followed by the bill layout, printed through the browser. */
function printPortalBills(data: BillsPayload, bills: PortalBill[]) {
  const title = (data.branding?.configured && data.branding.hospital_title) || data.hospital.title || data.hospital.name;
  const logo = data.branding?.logo?.data_uri || data.branding?.logo?.url || "";
  const body = bills.length > 1 ? billInvoiceCombinedHtml(bills, data.patient) : null;
  const inner = body ? body.replace(/^[\s\S]*<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, "") : billInvoiceBodyHtml(bills[0], data.patient);
  const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
  printViaIframe(`<html><head><title>Bills</title><style>${BILL_INVOICE_CSS}
    .pl{display:flex;align-items:center;gap:14px;border-bottom:2px solid #000;padding-bottom:10px;margin-bottom:14px}
    .pl img{height:64px;max-width:200px;object-fit:contain}.pl b{font-size:20px;font-family:Arial,sans-serif}</style></head>
    <body><div class="pl" data-hospai-shared-print-shell>${logo ? `<img src="${esc(logo)}" alt=""/>` : ""}<b>${esc(title || "")}</b></div>${inner}</body></html>`);
}

const RECORD_NAV: [string, string][] = [["lab_reports", "Lab Reports"], ["appointments", "Appointments"], ["vitals", "Vitals"], ["pharmacy", "Pharmacy"], ["discharge", "Admissions"]];

function RecordsView({ kind, onExpired }: { kind: string; onExpired: () => void }) {
  const { data, error } = useLoad<{ hospital: Hospital; title: string; columns: string[]; rows: (string | number)[][] }>(`/records/${kind}`, onExpired);
  if (error) return <p className="pp-error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const isMoney = (c: string) => /^(amount|gst|total)/i.test(c);
  // Pharmacy purchases: a "Total <date>" row after the last purchase of each day with two or more (Qty, Amount, GST and Total summed).
  const shown: { row: (string | number)[]; total: boolean }[] = [];
  if (kind === "pharmacy") {
    let acc = data.columns.map(() => 0);
    let count = 0;
    data.rows.forEach((row, i) => {
      const day = String(row[0] || "").slice(0, 10);
      shown.push({ row, total: false });
      count += 1;
      row.forEach((v, ci) => { if ((isMoney(data.columns[ci]) || /^qty/i.test(data.columns[ci])) && typeof v === "number") acc[ci] += v; });
      const next = i + 1 < data.rows.length ? String(data.rows[i + 1][0] || "").slice(0, 10) : null;
      if (next !== day) {
        if (count > 1) shown.push({ total: true, row: data.columns.map((c, ci) => (ci === 0 ? `Total ${day}` : isMoney(c) || /^qty/i.test(c) ? Math.round(acc[ci] * 100) / 100 : "")) });
        acc = data.columns.map(() => 0);
        count = 0;
      }
    });
  } else data.rows.forEach((row) => shown.push({ row, total: false }));
  return (
    <section className="pp-panel">
      <h1>{data.title}</h1>
      <p className="muted">From {data.hospital.title || data.hospital.name}.</p>
      {data.rows.length === 0 ? <p className="muted">No records yet.</p> : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead><tr>{data.columns.map((c) => <th key={c} style={{ textAlign: isMoney(c) ? "right" : "left", padding: "8px 10px", borderBottom: "2px solid #e2e8f0", whiteSpace: "nowrap" }}>{c}</th>)}</tr></thead>
            <tbody>{shown.map(({ row: r, total }, i) => <tr key={i} style={total ? { background: "#f1f5f9" } : undefined}>{r.map((v, j) => <td key={j} style={{ padding: "8px 10px", borderBottom: "1px solid #f1f5f9", textAlign: isMoney(data.columns[j]) ? "right" : "left", fontWeight: total || /^total/i.test(data.columns[j]) ? 700 : 400 }}>{v === "" ? "—" : /^(amount|gst|total)/i.test(data.columns[j]) && typeof v === "number" ? rupees(v) : v}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function BillsView({ onExpired }: { onExpired: () => void }) {
  const { data, error } = useLoad<BillsPayload>("/bills", onExpired);
  const [open, setOpen] = useState<number | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  if (error) return <p className="pp-error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const allPicked = data.bills.length > 0 && picked.size === data.bills.length;
  const toggle = (id: number) => setPicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const printSelected = () => { const chosen = data.bills.filter((b) => picked.has(b.id)); if (chosen.length) printPortalBills(data, chosen); };
  const due = data.bills.reduce((a, b) => a + Number(b.due_amount || 0), 0);
  return (
    <section className="pp-panel">
      <div className="pp-row">
        <h1>My Bills</h1>
        {data.bills.length > 0 && (
          <div className="pp-actions">
            <button className="pp-btn pp-ghost" disabled={picked.size === 0} onClick={printSelected}>Print selected{picked.size ? ` (${picked.size})` : ""}</button>
            <button className="pp-btn pp-ghost" onClick={() => printPortalBills(data, data.bills)}>Print all bills</button>
          </div>
        )}
      </div>
      <p className="muted">From {data.hospital.title || data.hospital.name}. {data.bills.length === 0 ? "" : due > 0 ? `Outstanding: ${rupees(due)}` : "No dues outstanding."}</p>
      {data.bills.length > 1 && (
        <label style={{ display: "flex", alignItems: "center", gap: 8, margin: "6px 0" }}>
          <input type="checkbox" style={{ width: 18, height: 18 }} checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(data.bills.map((b) => b.id)))} />
          <span>Select all</span>
        </label>
      )}
      {data.bills.length === 0 ? <p>No bills yet.</p> : data.bills.map((b) => (
        <article key={b.id} className="pp-rx" style={{ display: "block" }}>
          <div className="pp-row" style={{ alignItems: "flex-start", justifyContent: "space-between", gap: 16 }}>
            <label style={{ display: "flex", alignItems: "flex-start", gap: 10, flex: 1, cursor: "pointer" }}>
              <input type="checkbox" style={{ width: 18, height: 18, marginTop: 4 }} checked={picked.has(b.id)} onChange={() => toggle(b.id)} aria-label={`Select bill ${b.invoice_no}`} />
              <div><strong>{b.invoice_no}</strong><span className={`pp-badge ${Number(b.due_amount) > 0 ? "pp-bad" : "pp-ok"}`}>{Number(b.due_amount) > 0 ? "Due" : "Paid"}</span>
              <div className="muted">{fmtDate(b.date)} · {b.module}</div>
              <div style={{ marginTop: 4, fontWeight: 600 }}>{billLines(b).map((l) => `${l.name}${(l.quantity || 1) > 1 ? ` × ${l.quantity}` : ""}`).join(", ")}</div></div>
            </label>
            <div style={{ textAlign: "right", whiteSpace: "nowrap", flex: "0 0 auto" }}><strong style={{ fontSize: "1.05em" }}>{rupees(b.total_amount)}</strong>{Number(b.due_amount) > 0 && <div className="muted">Due {rupees(b.due_amount)}</div>}</div>
          </div>
          <div className="pp-actions" style={{ display: "flex", gap: 16, justifyContent: "flex-start", margin: "8px 0 0 28px" }}>
            <button className="pp-link" onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? "Hide details" : "View details"}</button>
            <button className="pp-link" onClick={() => printPortalBills(data, [b])}>Print / save PDF</button>
          </div>
          {open === b.id && (
            <div style={{ margin: "10px 0 0 28px", padding: "10px 14px", background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 8 }}>
              <ul className="pp-list">{billLines(b).map((i, k) => <li key={k}>{i.name}{(i.quantity || 1) > 1 ? ` × ${i.quantity}` : ""}<span className="muted"> · {rupees(i.amount)}</span></li>)}</ul>
              <p className="muted">Paid {rupees(b.paid_amount)} · Balance {rupees(b.due_amount)}</p>
              {b.payments.length > 0 && <ul className="pp-list">{b.payments.map((p, k) => <li key={k}>{rupees(p.amount)} by {(p.payment_mode || "").toUpperCase()}<span className="muted"> · {fmtTime(p.created_at)}</span></li>)}</ul>}
            </div>
          )}
        </article>
      ))}
    </section>
  );
}
