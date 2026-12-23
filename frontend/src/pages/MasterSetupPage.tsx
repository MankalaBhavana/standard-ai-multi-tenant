import { useCallback, useEffect, useState } from "react";
import type { Dispatch, FormEvent, SetStateAction } from "react";
import { Button, ConfirmDialog, Input, Table, TableCell, TableHead, TableRow } from "../components/ui";
import { apiFetch, reportError } from "../lib/api";
import type { Notice } from "../types";
import OpPage from "./OpPage";
import TitleManager from "../components/TitleManager";
import LabDiagnosticsCataloguePage from "./LabDiagnosticsCataloguePage";

type Props = {
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  canEdit: boolean;
};

type Service = { id: number; service_name: string; price: number };
type Tab = "scheduling" | "services" | "tests" | "portal" | "titles";

const inr = (v: number) => `₹${Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

function ServicesPanel({ setNotice, canEdit }: Props) {
  const [services, setServices] = useState<Service[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [confirmingAdd, setConfirmingAdd] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ services: Service[] }>("/api/master-setup/services");
      setServices(res.services || []);
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number }, "Unable to load services.");
    } finally {
      setLoading(false);
    }
  }, [setNotice]);

  useEffect(() => { void load(); }, [load]);

  const reset = () => { setEditingId(null); setName(""); setPrice(""); };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (editingId) void save();
    else setConfirmingAdd(true);
  };

  const save = async () => {
    setSaving(true);
    try {
      const body = JSON.stringify({ service_name: name, price: Number(price) });
      if (editingId) await apiFetch(`/api/master-setup/services/${editingId}`, { method: "PUT", body });
      else await apiFetch("/api/master-setup/services", { method: "POST", body });
      setNotice({ type: "success", message: editingId ? "Service updated." : "Service added." });
      reset();
      await load();
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number }, "Unable to save the service.");
    } finally {
      setSaving(false);
      setConfirmingAdd(false);
    }
  };

  const remove = async (service: Service) => {
    if (!window.confirm(`Delete service "${service.service_name}"?`)) return;
    try {
      await apiFetch(`/api/master-setup/services/${service.id}`, { method: "DELETE" });
      setNotice({ type: "success", message: "Service deleted." });
      if (editingId === service.id) reset();
      await load();
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number }, "Unable to delete the service.");
    }
  };

  const priceValid = price.trim() !== "" && Number(price) >= 0;

  return (
    <section className="module-page">
      <ConfirmDialog
        open={confirmingAdd}
        onClose={() => setConfirmingAdd(false)}
        onConfirm={save}
        loading={saving}
        title="Add this service?"
        description="Check the details before adding to the services price list."
        details={[["Service", name.trim()], ["Price", inr(Number(price))]]}
        confirmLabel="Add Service"
        confirmVariant="primary"
      />
      <div className="op-desk-stack">
        <div className="panel">
          <div className="module-panel-head"><h3>{editingId ? "Edit Service" : "Add Service"}</h3></div>
          <form className="module-inline-actions" onSubmit={submit} style={{ marginBottom: 8, flexWrap: "wrap" }}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Service name (e.g. Dressing, Nebulization)" aria-label="Service name" disabled={!canEdit} style={{ minWidth: 260 }} />
            <Input type="number" min="0" step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Price (₹)" aria-label="Service price" disabled={!canEdit} style={{ maxWidth: 180 }} />
            <Button type="submit" variant="primary" disabled={!canEdit || saving || !name.trim() || !priceValid}>
              {saving ? "Saving..." : editingId ? "Update Service" : "Add Service"}
            </Button>
            {editingId ? <Button type="button" variant="secondary" onClick={reset}>Cancel</Button> : null}
          </form>
        </div>

        <div className="panel">
          <div className="module-panel-head"><h3>Services &amp; Prices</h3></div>
          {loading ? <p className="muted">Loading services...</p> : services.length === 0 ? (
            <p className="muted">No services added yet.</p>
          ) : (
            <Table className="module-table" aria-label="Services list">
              <TableHead>
                <TableCell>#</TableCell>
                <TableCell>Service</TableCell>
                <TableCell>Price</TableCell>
                <TableCell>Actions</TableCell>
              </TableHead>
              {services.map((s, i) => (
                <TableRow key={s.id}>
                  <TableCell>{i + 1}</TableCell>
                  <TableCell>{s.service_name}</TableCell>
                  <TableCell>{inr(s.price)}</TableCell>
                  <TableCell>
                    <div className="module-inline-actions">
                      <Button type="button" variant="secondary" disabled={!canEdit} onClick={() => { setEditingId(s.id); setName(s.service_name); setPrice(String(s.price)); }}>Edit</Button>
                      <Button type="button" variant="destructive" disabled={!canEdit} onClick={() => void remove(s)}>Delete</Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </Table>
          )}
        </div>
      </div>
    </section>
  );
}

type Vis = { sections: Record<string, boolean>; detail_fields: Record<string, boolean>; bill_options: Record<string, boolean> };
const PORTAL_SECTIONS: [string, string, string][] = [
  ["prescriptions", "Prescriptions", "The patient's prescriptions and the PDF download."],
  ["bills", "Bills", "Every bill with its items and payments, printable by the patient."],
  ["surveys", "Surveys", "Feedback surveys sent to the patient portal."],
  ["details", "My details", "The patient's registration details on the dashboard."],
  ["lab_reports", "Lab & imaging reports", "Tests ordered for the patient with their progress and report status."],
  ["appointments", "Appointments & visits", "Past and upcoming appointments with doctor, department and status."],
  ["vitals", "Vitals", "BP, pulse, temperature, SpO2, weight and height recorded for the patient."],
  ["pharmacy", "Pharmacy purchases", "Medicines dispensed to the patient with quantity and amount."],
  ["discharge", "Admissions & discharge", "Inpatient stays with admit / discharge dates, ward, bed and doctor."],
];
const PORTAL_DETAIL_FIELDS: [string, string][] = [
  ["age_gender", "Age / Gender"], ["dob", "Date of birth"], ["blood_group", "Blood group"], ["body", "Weight / Height"],
  ["phone", "Mobile"], ["email", "Email"], ["marital_status", "Marital status"], ["nationality", "Nationality"],
  ["allergies", "Allergies"], ["emergency", "Emergency contact"],
];
const PORTAL_BILL_OPTIONS: [string, string][] = [["items", "Itemised services on each bill"], ["payments", "Payment history on each bill"]];

function PortalSettingsPanel({ setNotice, canEdit }: Props) {
  const [vis, setVis] = useState<Vis | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiFetch<{ visibility: Vis }>("/api/patient-portal/staff/visibility")
      .then((r) => setVis(r.visibility))
      .catch((e) => reportError(setNotice, e as { message?: string; status?: number }, "Unable to load the portal settings."));
  }, [setNotice]);

  const flip = (group: keyof Vis, key: string) => setVis((v) => (v ? { ...v, [group]: { ...v[group], [key]: !v[group][key] } } : v));

  const save = async () => {
    if (!vis) return;
    setSaving(true);
    try {
      const r = await apiFetch<{ visibility: Vis }>("/api/patient-portal/staff/visibility", { method: "PUT", body: JSON.stringify(vis) });
      setVis(r.visibility);
      setNotice({ type: "success", message: "Patient portal settings saved." });
    } catch (e) {
      reportError(setNotice, e as { message?: string; status?: number }, "Unable to save the portal settings.");
    } finally {
      setSaving(false);
    }
  };

  const check = (group: keyof Vis, key: string, label: string, hint?: string, disabled = false) => (
    <label key={`${group}-${key}`} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "8px 0", cursor: canEdit && !disabled ? "pointer" : "default", opacity: disabled ? 0.5 : 1 }}>
      <input type="checkbox" style={{ width: 18, height: 18, marginTop: 2 }} checked={!!vis?.[group][key]} disabled={!canEdit || disabled} onChange={() => flip(group, key)} />
      <span><strong>{label}</strong>{hint ? <span className="muted" style={{ display: "block", fontSize: 13 }}>{hint}</span> : null}</span>
    </label>
  );

  if (!vis) return <section className="module-page"><p className="muted">Loading portal settings...</p></section>;
  return (
    <section className="module-page">
      <div className="op-desk-stack">
        <div className="panel">
          <div className="module-panel-head"><h3>Sections patients can open</h3></div>
          <p className="muted" style={{ marginTop: 0 }}>Untick a section to hide it from every patient of this hospital. Hidden data is not sent to the portal at all.</p>
          {PORTAL_SECTIONS.map(([k, label, hint]) => check("sections", k, label, hint))}
        </div>
        <div className="panel">
          <div className="module-panel-head"><h3>Details shown under "My details"</h3></div>
          <p className="muted" style={{ marginTop: 0 }}>Patient ID and name are always shown.{!vis.sections.details ? " (My details is switched off above.)" : ""}</p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", columnGap: 24 }}>
            {PORTAL_DETAIL_FIELDS.map(([k, label]) => check("detail_fields", k, label, undefined, !vis.sections.details))}
          </div>
        </div>
        <div className="panel">
          <div className="module-panel-head"><h3>What each bill shows</h3></div>
          {PORTAL_BILL_OPTIONS.map(([k, label]) => check("bill_options", k, label, undefined, !vis.sections.bills))}
        </div>
        <div><Button type="button" variant="primary" onClick={() => void save()} disabled={!canEdit || saving}>{saving ? "Saving..." : "Save portal settings"}</Button></div>
      </div>
    </section>
  );
}

function TitlesPanel({ setNotice, canEdit }: Props) {
  return (
    <section className="module-page">
      <div className="panel"><TitleManager setNotice={setNotice} canEdit={canEdit} /></div>
    </section>
  );
}

export default function MasterSetupPage({ setNotice, canEdit, canManageTests }: Props & { canManageTests: boolean }) {
  const [tab, setTab] = useState<Tab>("scheduling");
  return (
    <section className="module-page">
      <div className="module-inline-actions" style={{ marginBottom: 12 }} role="tablist" aria-label="Master setup">
        <Button type="button" role="tab" aria-selected={tab === "scheduling"} variant={tab === "scheduling" ? "primary" : "secondary"} onClick={() => setTab("scheduling")}>Doctor Scheduling</Button>
        <Button type="button" role="tab" aria-selected={tab === "services"} variant={tab === "services" ? "primary" : "secondary"} onClick={() => setTab("services")}>Add Services</Button>
        {canManageTests && <Button type="button" role="tab" aria-selected={tab === "tests"} variant={tab === "tests" ? "primary" : "secondary"} onClick={() => setTab("tests")}>Lab Tests</Button>}
        <Button type="button" role="tab" aria-selected={tab === "portal"} variant={tab === "portal" ? "primary" : "secondary"} onClick={() => setTab("portal")}>Patient Portal</Button>
        <Button type="button" role="tab" aria-selected={tab === "titles"} variant={tab === "titles" ? "primary" : "secondary"} onClick={() => setTab("titles")}>Titles</Button>
      </div>
      {tab === "scheduling" ? <OpPage setNotice={setNotice} canEdit={canEdit} /> : tab === "services" ? <ServicesPanel setNotice={setNotice} canEdit={canEdit} /> : tab === "tests" ? <LabDiagnosticsCataloguePage setNotice={setNotice} /> : tab === "titles" ? <TitlesPanel setNotice={setNotice} canEdit={canEdit} /> : <PortalSettingsPanel setNotice={setNotice} canEdit={canEdit} />}
    </section>
  );
}
