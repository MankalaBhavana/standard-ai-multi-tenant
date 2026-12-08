import { useState, useRef } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { Button, Input } from "./ui";
import BrandLogo from "./BrandLogo";
import { getHospitalCode } from "../lib/api";

type Props = {
  /** "platform" / "organization" = the vendor and hospital-group console sign-ins: same look, no hospital code,
   *  shows the server's message on failure. */
  variant?: "hospital" | "platform" | "organization";
  onLogin: (username: string, password: string, hospitalCode?: string) => Promise<void>;
};

const LOGO_BASE = import.meta.env.BASE_URL || "./";

export default function AuthView({ onLogin, variant = "hospital" }: Props) {
  const isOrg = variant === "organization";
  const isPlatform = variant === "platform" || isOrg;
  const formRef = useRef<HTMLFormElement>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAdminNote, setShowAdminNote] = useState(false);

  const doSubmitForm = () => {
    if (formRef.current) {
      if (typeof formRef.current.requestSubmit === "function") {
        formRef.current.requestSubmit();
      } else {
        formRef.current.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
      }
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const form = event.currentTarget;
    const username = ((form.elements.namedItem("username") as HTMLInputElement)?.value || "").trim();
    const password = (form.elements.namedItem("password") as HTMLInputElement)?.value || "";
    const hospitalCode = ((form.elements.namedItem("hospital_code") as HTMLInputElement)?.value || "").trim().toLowerCase();
    if (!username) {
      setError("Please enter your username.");
      document.getElementById("login-username")?.focus();
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      document.getElementById("login-password")?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onLogin(username, password, hospitalCode || undefined);
    } catch (err) {
      // Generic on purpose -- never reveal which field was wrong. The platform console passes its own safe message (e.g. locked account).
      setError(isPlatform && err instanceof Error && err.message ? err.message : "Invalid credentials");
    } finally {
      setSubmitting(false);
    }
  };

  const trackCapsLock = (event: KeyboardEvent<HTMLInputElement>) => {
    if (typeof event.getModifierState === "function") {
      setCapsLockOn(event.getModifierState("CapsLock"));
    }
  };

  return (
    <div className="login-page">
      <div className="login-hero">
        {/* Animated Clinical SVG Background Layer */}
        <svg className="login-hero-bg-svg" aria-hidden="true" viewBox="0 0 800 800" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <pattern id="clinical-grid" width="48" height="48" patternUnits="userSpaceOnUse">
              <path d="M 48 0 L 0 0 0 48" fill="none" stroke="#172B42" strokeWidth="1" strokeOpacity="0.65" />
              <circle cx="48" cy="48" r="1" fill="#2DD4BF" fillOpacity="0.22" />
            </pattern>
            <radialGradient id="teal-glow-1" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#2DD4BF" stopOpacity="0.2" />
              <stop offset="100%" stopColor="#2DD4BF" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="teal-glow-2" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#0D9488" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#0D9488" stopOpacity="0" />
            </radialGradient>
          </defs>

          <rect width="100%" height="100%" fill="url(#clinical-grid)" />

          {/* Concentric Orbital Rings (Top Right) */}
          <g className="anim-drift-slow" transform="translate(640, 150)">
            <circle r="190" fill="url(#teal-glow-1)" />
            <circle r="130" fill="none" stroke="#2DD4BF" strokeOpacity="0.14" strokeWidth="1" strokeDasharray="4 8" />
            <circle r="210" fill="none" stroke="#2DD4BF" strokeOpacity="0.08" strokeWidth="1" />
          </g>

          {/* Concentric Orbital Rings (Bottom Left) */}
          <g className="anim-drift-reverse" transform="translate(110, 680)">
            <circle r="220" fill="url(#teal-glow-2)" />
            <circle r="150" fill="none" stroke="#0D9488" strokeOpacity="0.18" strokeWidth="1" strokeDasharray="6 10" />
          </g>

          {/* Clinical Telemetry Waveform */}
          <path
            className="anim-wave-flow"
            d="M -20 440 L 140 440 L 175 440 L 195 400 L 215 475 L 235 375 L 255 460 L 275 440 L 420 440 L 445 440 L 460 415 L 475 465 L 490 390 L 505 450 L 520 440 L 820 440"
            fill="none"
            stroke="#2DD4BF"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Floating Pulsing Clinical Nodes */}
          <circle className="anim-node-pulse" cx="235" cy="375" r="3" fill="#2DD4BF" style={{ animationDelay: "0s" }} />
          <circle className="anim-node-pulse" cx="490" cy="390" r="3" fill="#2DD4BF" style={{ animationDelay: "1.1s" }} />
          <circle className="anim-node-pulse" cx="640" cy="150" r="3" fill="#2DD4BF" style={{ animationDelay: "2.2s" }} />
          <circle className="anim-node-pulse" cx="110" cy="680" r="3" fill="#2DD4BF" style={{ animationDelay: "0.6s" }} />
        </svg>

        <div className="login-hero-inner">
          {/* Top Brand Context */}
          <div className="login-hero-top">
            <div className="login-hero-logo">
              <img
                src={`${LOGO_BASE}kalpra_logo.png`}
                alt="Kalpra Tech – Your AI & Gen AI Partner"
                className="login-hero-logo-img"
                loading="eager"
                decoding="sync"
              />
            </div>
            <span className="login-hero-badge">Hospital Management System</span>
          </div>

          {/* Core Value Proposition & AI Capability Matrix */}
          <div className="login-hero-center">
            <div>
              <span className="login-hero-eyebrow">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 3h6l1 3h3a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h3l1-3z" />
                  <path d="M12 11v6" />
                  <path d="M9 14h6" />
                </svg>
                AI-Driven Healthcare Optimization
              </span>
              <h1 className="login-hero-headline">
                Where care meets <span className="login-hero-accent">intelligence.</span>
              </h1>
              <p className="login-hero-quote">
                Built for clinical teams, front-desk coordinators, and hospital administrators to streamline patient flow, diagnostics, and billing in one unified workspace.
              </p>
            </div>

            <div className="login-ai-section">
              <p className="login-ai-heading">AI that assists your team</p>
              <ul className="login-ai-grid">
                <li className="login-ai-card anim-card-enter" style={{ animationDelay: "0.08s" }}>
                  <div className="login-ai-card-orbit anim-border-orbit" aria-hidden="true" />
                  <div className="login-ai-card-inner">
                    <span className="login-ai-icon" aria-hidden="true">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                        <line x1="8" y1="13" x2="16" y2="13" />
                        <line x1="8" y1="17" x2="14" y2="17" />
                      </svg>
                    </span>
                    <span className="login-ai-text">
                      <strong>AI Discharge Summaries</strong>
                      <span>Structured clinical handoffs</span>
                    </span>
                  </div>
                </li>

                <li className="login-ai-card anim-card-enter" style={{ animationDelay: "0.18s" }}>
                  <div className="login-ai-card-orbit anim-border-orbit" style={{ animationDelay: "-1.4s" }} aria-hidden="true" />
                  <div className="login-ai-card-inner">
                    <span className="login-ai-icon" aria-hidden="true">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 3h6" />
                        <path d="M10 3v6.5L4.5 19a1.5 1.5 0 0 0 1.3 2.25h12.4A1.5 1.5 0 0 0 19.5 19L14 9.5V3" />
                        <path d="M7.5 15h9" />
                      </svg>
                    </span>
                    <span className="login-ai-text">
                      <strong>Lab Report Reading</strong>
                      <span>Rapid diagnostic extraction</span>
                    </span>
                  </div>
                </li>

                <li className="login-ai-card anim-card-enter" style={{ animationDelay: "0.28s" }}>
                  <div className="login-ai-card-orbit anim-border-orbit" style={{ animationDelay: "-2.8s" }} aria-hidden="true" />
                  <div className="login-ai-card-inner">
                    <span className="login-ai-icon" aria-hidden="true">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 12.5 3 8.4 8.4 0 0 1 21 11.5z" />
                      </svg>
                    </span>
                    <span className="login-ai-text">
                      <strong>Patient Reach AI</strong>
                      <span>Follow-up &amp; visit reminders</span>
                    </span>
                  </div>
                </li>

                <li className="login-ai-card anim-card-enter" style={{ animationDelay: "0.38s" }}>
                  <div className="login-ai-card-orbit anim-border-orbit" style={{ animationDelay: "-4.2s" }} aria-hidden="true" />
                  <div className="login-ai-card-inner">
                    <span className="login-ai-icon" aria-hidden="true">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 7V5a2 2 0 0 1 2-2h2" />
                        <path d="M17 3h2a2 2 0 0 1 2 2v2" />
                        <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
                        <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
                        <line x1="7" y1="12" x2="17" y2="12" />
                      </svg>
                    </span>
                    <span className="login-ai-text">
                      <strong>Document Scanning</strong>
                      <span>Automated record indexing</span>
                    </span>
                  </div>
                </li>
              </ul>
            </div>
          </div>

          {/* Clinical Governance Footer */}
          <div className="login-hero-footer">
            <span className="login-hero-footer-left">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#2DD4BF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <path d="M9 12l2 2 4-4" />
              </svg>
              Every AI draft is reviewed by your clinical team.
            </span>
            <span className="login-hero-version">v2.4</span>
          </div>
        </div>
      </div>

      <div className="login-panel">
        <div className="login-panel-inner">
          <div className="login-brand">
            <BrandLogo />
          </div>

          <h2 className="login-title">{isOrg ? "Group Console" : isPlatform ? "Platform Admin Console" : "Welcome to HospAI"}</h2>
          <p className="login-subtitle">{isOrg ? "Sign in to see your hospitals together." : isPlatform ? "Sign in to manage hospitals, databases and module access." : "Sign in to your hospital workspace."}</p>

          <form ref={formRef} className="login-form" onSubmit={handleSubmit} noValidate>
            <label className="ui-label" htmlFor="login-username">
              {isPlatform ? "Username" : "Username or email"}
              <Input
                id="login-username"
                name="username"
                placeholder={isPlatform ? "username" : "username or email"}
                autoFocus
                required
                autoComplete="username"
                onKeyDown={(e) => {
                  trackCapsLock(e);
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const passInput = document.getElementById("login-password") as HTMLInputElement | null;
                    if (passInput && passInput.value.trim().length > 0) {
                      doSubmitForm();
                    } else {
                      passInput?.focus();
                    }
                  }
                }}
              />
            </label>
            {!isPlatform && (
            <label className="ui-label" htmlFor="login-hospital">
              Hospital code
              <Input
                id="login-hospital"
                name="hospital_code"
                placeholder="hospital code"
                defaultValue={getHospitalCode()}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </label>
            )}
            <label className="ui-label" htmlFor="login-password">
              Password
              <div className="login-password-wrap">
                <Input
                  id="login-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••"
                  required
                  autoComplete="current-password"
                  onKeyUp={trackCapsLock}
                  onKeyDown={(e) => {
                    trackCapsLock(e);
                    if (e.key === "Enter") {
                      e.preventDefault();
                      doSubmitForm();
                    }
                  }}
                  style={{ paddingRight: "44px" }}
                />
                <button
                  type="button"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="login-password-toggle"
                  onClick={() => setShowPassword((value) => !value)}
                >
                  {showPassword ? (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20C7 20 2.73 16.89 1 12a19.9 19.9 0 0 1 5.06-7.06" />
                      <path d="M10.58 10.58A2 2 0 0 0 12 14a2 2 0 0 0 1.42-.58" />
                      <path d="M9.9 4.24A10.7 10.7 0 0 1 12 4c5 0 9.27 3.11 11 8a19.8 19.8 0 0 1-2.16 3.19" />
                      <line x1="2" y1="2" x2="22" y2="22" />
                    </svg>
                  ) : (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>
              {capsLockOn && (
                <span className="login-capslock-hint" role="alert">
                  Caps Lock is on
                </span>
              )}
            </label>

            {error && (
              <div className="login-error" role="alert">
                {error}
              </div>
            )}

            <Button type="submit" variant="primary" className="login-submit" disabled={submitting}>
              {submitting ? "Signing in..." : <>Sign in <span aria-hidden="true">→</span></>}
            </Button>
          </form>

          <div className="login-footer">
            <p className="login-help">
              <span className="login-help-label">Need help?</span>
              <button
                type="button"
                className="link login-help-link"
                onClick={() => setShowAdminNote((value) => !value)}
                aria-expanded={showAdminNote}
              >
                Contact your administrator
              </button>
            </p>
            {showAdminNote && (
              <div className="login-admin-note" role="note">
                Access to HospAI is managed by your hospital's admin team. Reach out to them to get a username set up
                or your password reset.
              </div>
            )}
            {isPlatform ? (
              <p className="login-help">
                <span className="login-help-label">Hospital user?</span>
                <a className="link login-help-link" href="/">Hospital sign-in</a>
              </p>
            ) : (
              <>
                <p>Access is based on your assigned role.</p>
                <p className="login-help">
                  <span className="login-help-label">Platform or group admin?</span>
                  <a className="link login-help-link" href="/platform-admin">Platform console</a>
                  {" · "}
                  <a className="link login-help-link" href="/org">Group console</a>
                </p>
              </>
            )}
            <p className="login-footer-brand">HospAI • Connected care, simplified</p>
            {/* Narrow screens hide the left panel, so the Kalpra Tech logo moves here. */}
            <img className="login-footer-kalpra" src={`${LOGO_BASE}kalpra_logo.png`} alt="Kalpra Tech" loading="lazy" />
          </div>
        </div>
      </div>
    </div>
  );
}
