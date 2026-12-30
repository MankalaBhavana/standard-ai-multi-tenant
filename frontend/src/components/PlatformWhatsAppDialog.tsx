import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Label } from "./ui";
import PhoneInput from "./PhoneInput";
import { splitStoredPhone, validateMobileByCountry } from "../lib/phone";
import { PlatformApiError, platformFetch } from "../lib/platformApi";

type Settings = { number: string; phone_number_id: string; business_account_id: string; token_saved: boolean; enabled: boolean };
type Connection = { display_phone_number: string; verified_name?: string | null; quality_rating?: string | null; number_matches: boolean | null };

type Props = {
  hospital: { code: string; name: string };
  onClose: () => void;
  /** Called after the settings are saved or removed, so the hospital list can refresh. */
  onChanged: () => Promise<unknown> | void;
  onUnauthorized?: () => void;
};

/** A country code and local digits -> "+919876543210", the form the server stores. */
const international = (phone: { countryCode: string; value: string }) => (phone.value ? `${phone.countryCode}${phone.value}` : "");

const fullRow = { gridColumn: "1 / -1", maxWidth: 460 };
const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: "0.75rem 1rem" };

/** A hospital's WhatsApp Business number and Meta credentials. The access token can be replaced but never read back. */
export default function PlatformWhatsAppDialog({ hospital, onClose, onChanged, onUnauthorized }: Props) {
  const base = `/api/platform/hospitals/${hospital.code}/whatsapp`;
  const [form, setForm] = useState<Settings | null>(null);
  const [token, setToken] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [number, setNumber] = useState({ countryCode: "+91", value: "" });
  const [to, setTo] = useState({ countryCode: "+91", value: "" });
  const [test, setTest] = useState({ template: "hello_world", language: "en_US" });

  const fail = useCallback((error: unknown) => {
    if (error instanceof PlatformApiError && error.status === 401) onUnauthorized?.();
    setMessage({ kind: "error", text: error instanceof Error ? error.message : "Request failed." });
  }, [onUnauthorized]);

  useEffect(() => {
    platformFetch<{ whatsapp: Settings }>(base).then((d) => { setForm(d.whatsapp); setNumber(splitStoredPhone(d.whatsapp.number)); }).catch(fail);
  }, [base, fail]);

  const act = async (action: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try { setMessage({ kind: "ok", text: await action() }); } catch (error) { fail(error); }
    setBusy(false);
  };

  const edit = (patch: Partial<Settings>) => { setForm((f) => (f ? { ...f, ...patch } : f)); setDirty(true); };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    const numberError = validateMobileByCountry(number.value, number.countryCode, false);
    if (numberError) { setMessage({ kind: "error", text: numberError }); return; }
    void act(async () => {
      const d = await platformFetch<{ whatsapp: Settings }>(base, { method: "PUT", body: { ...form, number: international(number), access_token: token } });
      setForm(d.whatsapp); setToken(""); setDirty(false);
      await onChanged();
      return "Saved.";
    });
  };

  const check = () => void act(async () => {
    const found = await platformFetch<Connection>(`${base}/check`, { method: "POST" });
    const who = [found.verified_name, found.display_phone_number].filter(Boolean).join(", ") || "the number";
    if (found.number_matches === false) throw new Error(`Connected, but these details belong to ${who}, not to the number saved above.`);
    return `Connected to ${who}.`;
  });

  const sendTest = () => void act(async () => {
    const toError = validateMobileByCountry(to.value, to.countryCode, true);
    if (toError) throw new Error(toError);
    await platformFetch(`${base}/test`, { method: "POST", body: { ...test, to: international(to) } });
    return "WhatsApp accepted the test message. Check the phone to confirm it arrived.";
  });

  const remove = () => {
    if (!window.confirm(`Remove the WhatsApp settings of ${hospital.name}? The saved access token is deleted.`)) return;
    void act(async () => {
      const d = await platformFetch<{ whatsapp: Settings }>(base, { method: "DELETE" });
      setForm(d.whatsapp); setNumber({ countryCode: "+91", value: "" }); setToken(""); setDirty(false);
      await onChanged();
      return "Removed.";
    });
  };

  const ready = !!form && form.token_saved && !dirty && !token;

  return (
    <div role="dialog" aria-modal="true" aria-label={`WhatsApp settings for ${hospital.name}`} className="pc-modal-backdrop">
      <div className="pc-dialog">
        <h3 style={{ marginTop: 0 }}>WhatsApp settings for {hospital.name}</h3>
        <p className="muted" style={{ marginTop: 0 }}>Register the number in Meta first; the two IDs and the access token come from there.</p>
        {message && (
          <div role="alert" className={message.kind === "error" ? "login-error" : undefined}
            style={message.kind === "ok" ? { padding: "0.55rem 0.8rem", borderRadius: 8, background: "#e8f6ee", color: "#1d6b3f", fontWeight: 600, marginBottom: 8 } : { marginBottom: 8 }}>
            {message.text}
          </div>
        )}
        {!form ? <p className="muted">Loading...</p> : (
          <>
            <form onSubmit={save}>
              <div style={grid}>
                <div style={fullRow}>
                  <Label>WhatsApp number</Label>
                  <PhoneInput countryCode={number.countryCode} value={number.value} onChange={(next) => { setNumber(next); setDirty(true); }} />
                </div>
                <Label>Phone number ID<Input value={form.phone_number_id} onChange={(e) => edit({ phone_number_id: e.target.value })} inputMode="numeric" autoComplete="off" /></Label>
                <Label>Business account ID<Input value={form.business_account_id} onChange={(e) => edit({ business_account_id: e.target.value })} inputMode="numeric" autoComplete="off" /></Label>
                <Label>Access token<Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={form.token_saved ? "Saved. Type to replace" : ""} autoComplete="new-password" /></Label>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 8, margin: "0.75rem 0" }}>
                <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={form.enabled} onChange={(e) => edit({ enabled: e.target.checked })} /> WhatsApp is switched on for this hospital
              </label>
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                <Button type="submit" variant="primary" disabled={busy}>Save</Button>
                <Button type="button" variant="ghost" onClick={check} disabled={busy || !ready}>Check connection</Button>
                {form.token_saved && <Button type="button" variant="ghost" className="pc-danger" onClick={remove} disabled={busy}>Remove</Button>}
              </div>
            </form>

            <h4 style={{ marginBottom: 4 }}>Send a test message</h4>
            <p className="muted" style={{ marginTop: 0 }}>Uses a template approved in Meta. <code>hello_world</code> works only from Meta&apos;s own test numbers.</p>
            <div style={grid}>
              <div style={fullRow}>
                <Label>Send to</Label>
                <PhoneInput countryCode={to.countryCode} value={to.value} onChange={setTo} />
              </div>
              <Label>Template name<Input value={test.template} onChange={(e) => setTest({ ...test, template: e.target.value })} /></Label>
              <Label>Language code<Input value={test.language} onChange={(e) => setTest({ ...test, language: e.target.value })} /></Label>
            </div>
            <div style={{ display: "flex", gap: "0.5rem", justifyContent: "space-between", marginTop: "0.75rem", flexWrap: "wrap" }}>
              <Button type="button" variant="ghost" onClick={sendTest} disabled={busy || !ready || !to.value}>Send test message</Button>
              <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
            </div>
          </>
        )}
        {!form && <Button type="button" variant="ghost" onClick={onClose}>Close</Button>}
      </div>
    </div>
  );
}
