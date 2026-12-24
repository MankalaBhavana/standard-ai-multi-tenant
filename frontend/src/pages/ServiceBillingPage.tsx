import { useCallback, useEffect, useMemo, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Button, Input, Select, Table, TableCell, TableHead, TableRow } from "../components/ui";
import { apiFetch, reportError } from "../lib/api";
import { fullPatientName, lookupPatientByUhid } from "../lib/patientLookup";
import { printViaIframe } from "../lib/printViaIframe";
import type { Notice, Patient } from "../types";
import DiscountToggle from "../components/DiscountToggle";
import { applyDiscount, cleanDiscount, type DiscountMode } from "../lib/discount";

type Props = { setNotice: Dispatch<SetStateAction<Notice | null>>; canEdit: boolean };
type Service = { id: number; service_name: string; price: number };
type LabTest = { id: number; code: string; name: string; service_type: string; rate: number };
type Line = { source: "service" | "lab"; service_id: number; service_name: string; price: number; quantity: number };
type BillItem = { service_name: string; quantity: number; unit_price: number; amount: number };
type Bill = {
  id: number; invoice_no: string; patient_id: string; patient_name?: string; subtotal: number; discount: number;
  total_amount: number; paid_amount: number; due_amount: number; payment_status: string; payment_mode?: string;
  created_at?: string; items: BillItem[];
};

const inr = (v: number) => `₹${Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

function printBill(b: Bill) {
  const rows = b.items.map((it, i) => `<tr><td>${i + 1}</td><td>${esc(it.service_name)}</td><td style="text-align:right">${it.quantity}</td><td style="text-align:right">${inr(it.unit_price)}</td><td style="text-align:right">${inr(it.amount)}</td></tr>`).join("");
  printViaIframe(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(b.invoice_no)}</title>
    <style>body{font-family:Arial,sans-serif;color:#0f172a;padding:8px}h2{margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:12px}
    th,td{border:1px solid #cbd5e1;padding:6px 8px;font-size:13px;text-align:left}th{background:#f1f5f9}.tot td{border:none;text-align:right}</style></head><body>
    <h2>Service Bill</h2>
    <div style="font-size:13px">Invoice: <b>${esc(b.invoice_no)}</b> &nbsp;|&nbsp; Date: ${esc(b.created_at ? new Date(b.created_at).toLocaleString("en-IN") : new Date().toLocaleString("en-IN"))}<br/>
    Patient: <b>${esc(b.patient_name || "")}</b> (${esc(b.patient_id)})</div>
    <table><thead><tr><th>#</th><th>Service</th><th style="text-align:right">Qty</th><th style="text-align:right">Rate</th><th style="text-align:right">Amount</th></tr></thead><tbody>${rows}</tbody></table>
    <table class="tot"><tr><td>Subtotal</td><td style="width:120px">${inr(b.subtotal)}</td></tr>
    <tr><td>Discount</td><td>-${inr(b.discount)}</td></tr>
    <tr><td><b>Total</b></td><td><b>${inr(b.total_amount)}</b></td></tr>
    <tr><td>Paid (${esc((b.payment_mode || "").toUpperCase())})</td><td>${inr(b.paid_amount)}</td></tr>
    <tr><td>Balance due</td><td>${inr(b.due_amount)}</td></tr></table></body></html>`);
}

export default function ServiceBillingPage({ setNotice, canEdit }: Props) {
  const [services, setServices] = useState<Service[]>([]);
  const [labTests, setLabTests] = useState<LabTest[]>([]);
  const [bills, setBills] = useState<Bill[]>([]);
  const [uhid, setUhid] = useState("");
  const [patient, setPatient] = useState<Patient | null>(null);
  const [looking, setLooking] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [lines, setLines] = useState<Line[]>([]);
  const [discount, setDiscount] = useState("");
  const [discountMode, setDiscountMode] = useState<DiscountMode>("flat");
  const [mode, setMode] = useState("cash");
  const [paid, setPaid] = useState("");
  const [paidEdited, setPaidEdited] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadBills = useCallback(async () => {
    try { setBills((await apiFetch<{ bills: Bill[] }>("/api/master-setup/service-bills")).bills || []); } catch { /* list is optional */ }
  }, []);

  useEffect(() => {
    (async () => {
      try { setServices((await apiFetch<{ services: Service[] }>("/api/master-setup/services")).services || []); }
      catch (e) { reportError(setNotice, e as { message?: string; status?: number }, "Unable to load services."); }
    })();
    (async () => {
      try { setLabTests((await apiFetch<{ tests: LabTest[] }>("/api/master-setup/lab-tests")).tests || []); } catch { /* catalogue is optional */ }
    })();
    void loadBills();
  }, [setNotice, loadBills]);

  const subtotal = useMemo(() => lines.reduce((a, l) => a + l.price * l.quantity, 0), [lines]);
  const disc = applyDiscount(subtotal, discountMode, discount).discount;
  const total = Math.round((subtotal - disc) * 100) / 100;
  // The amount received follows the bill total until the user types their own figure.
  const paidText = paidEdited ? paid : (total > 0 ? String(total) : "");
  const paidNum = Math.min(Math.max(Number(paidText) || 0, 0), total);
  const due = Math.round((total - paidNum) * 100) / 100;

  const find = async () => {
    setLooking(true);
    try {
      const p = await lookupPatientByUhid(uhid);
      setPatient(p);
      if (!p) setNotice({ type: "warning", message: "No patient found for that UHID / name / phone." });
    } finally { setLooking(false); }
  };

  type Option = { key: string; source: "service" | "lab"; id: number; name: string; price: number; group: string };
  const options = useMemo<Option[]>(() => {
    const q = query.trim().toLowerCase();
    const all: Option[] = [
      ...services.map((x) => ({ key: `svc:${x.id}`, source: "service" as const, id: x.id, name: x.service_name, price: x.price, group: "Services (Master Setup)" })),
      ...labTests.map((t) => ({ key: `lab:${t.id}`, source: "lab" as const, id: t.id, name: t.name, price: Number(t.rate) || 0, group: t.service_type === "IMAGING" ? "Imaging tests" : "Lab tests" })),
    ];
    const hits = q ? all.filter((o) => o.name.toLowerCase().includes(q) || (o.group.toLowerCase().includes(q) && q.length > 2)) : all;
    return hits.slice(0, 60);
  }, [services, labTests, query]);

  const addOption = (o: Option) => {
    setLines((prev) => prev.some((l) => l.service_id === o.id && l.source === o.source)
      ? prev.map((l) => (l.service_id === o.id && l.source === o.source ? { ...l, quantity: l.quantity + 1 } : l))
      : [...prev, { source: o.source, service_id: o.id, service_name: o.name, price: o.price, quantity: 1 }]);
    setQuery("");
    setOpen(false);
    setActive(0);
  };

  const reset = () => { setLines([]); setDiscount(""); setDiscountMode("flat"); setPaid(""); setPaidEdited(false); setMode("cash"); };

  const submit = async () => {
    if (!patient) return;
    setSaving(true);
    try {
      const res = await apiFetch<Bill & { items: BillItem[] }>("/api/master-setup/service-bills", {
        method: "POST",
        body: JSON.stringify({
          patient_id: patient.patient_id, discount: disc, payment_mode: mode,
          paid_amount: paidNum,
          items: lines.map((l) => ({ service_id: l.service_id, source: l.source, quantity: l.quantity })),
        }),
      });
      setNotice({ type: "success", message: `Bill ${res.invoice_no} created for ${inr(res.total_amount)}.` });
      printBill({ ...res, patient_id: patient.patient_id, patient_name: fullPatientName(patient) });
      reset();
      await loadBills();
    } catch (e) {
      reportError(setNotice, e as { message?: string; status?: number }, "Unable to create the bill.");
    } finally { setSaving(false); }
  };

  return (
    <section className="module-page">
      <div className="op-desk-stack">
        <div className="panel">
          <div className="module-panel-head"><h3>Bill Patient for Services</h3></div>
          <div className="module-inline-actions" style={{ marginBottom: 12, flexWrap: "wrap" }}>
            <Input value={uhid} onChange={(e) => setUhid(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void find(); }}
              placeholder="Patient UHID / name / phone" aria-label="Patient UHID" style={{ minWidth: 260 }} />
            <Button type="button" variant="secondary" onClick={() => void find()} disabled={looking || !uhid.trim()}>{looking ? "Searching..." : "Find Patient"}</Button>
          </div>
          {patient ? (
            <p style={{ margin: "0 0 12px" }}><strong>{fullPatientName(patient)}</strong> · {patient.patient_id}
              {patient.age != null ? ` · ${patient.age} yrs` : ""}{patient.gender ? ` · ${patient.gender}` : ""}{patient.phone ? ` · ${patient.phone}` : ""}</p>
          ) : null}

          <div style={{ position: "relative", maxWidth: 460, marginBottom: 12 }}>
            <Input
              value={query}
              disabled={!patient}
              placeholder={patient ? "Type to search a service or lab test…" : "Find a patient first"}
              aria-label="Search service or lab test"
              autoComplete="off"
              onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(0); }}
              onFocus={() => setOpen(true)}
              onBlur={() => setTimeout(() => setOpen(false), 150)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, options.length - 1)); }
                else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
                else if (e.key === "Enter") { e.preventDefault(); if (options[active]) addOption(options[active]); }
                else if (e.key === "Escape") setOpen(false);
              }}
            />
            {open && patient ? (
              <div role="listbox" style={{ position: "absolute", zIndex: 30, top: "100%", left: 0, right: 0, maxHeight: 280, overflowY: "auto", background: "#fff", border: "1px solid #cbd5e1", borderRadius: 8, boxShadow: "0 8px 24px rgba(15,23,42,.15)", marginTop: 4 }}>
                {options.length === 0 ? <div style={{ padding: "10px 12px", color: "#64748b" }}>No matching service or test.</div> : options.map((o, i) => (
                  <div key={o.key} role="option" aria-selected={i === active}
                    onMouseDown={(e) => { e.preventDefault(); addOption(o); }}
                    onMouseEnter={() => setActive(i)}
                    style={{ padding: "8px 12px", cursor: "pointer", display: "flex", justifyContent: "space-between", gap: 12, background: i === active ? "#e0f2fe" : "transparent" }}>
                    <span>{o.name}<small style={{ color: "#64748b", marginLeft: 8 }}>{o.group}</small></span>
                    <strong>{inr(o.price)}</strong>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {lines.length > 0 ? (
            <>
              <Table className="module-table" aria-label="Services on this bill">
                <TableHead>
                  <TableCell>Service</TableCell><TableCell>Rate</TableCell><TableCell>Qty</TableCell><TableCell>Amount</TableCell><TableCell>{" "}</TableCell>
                </TableHead>
                {lines.map((l) => (
                  <TableRow key={`${l.source}-${l.service_id}`}>
                    <TableCell>{l.service_name}</TableCell>
                    <TableCell>{inr(l.price)}</TableCell>
                    <TableCell>
                      <Input type="number" min="1" max="999" value={l.quantity} style={{ width: 80 }} aria-label={`Quantity for ${l.service_name}`}
                        onChange={(e) => { const q = Math.max(1, Math.min(999, Math.floor(Number(e.target.value) || 1))); setLines((p) => p.map((x) => (x.service_id === l.service_id && x.source === l.source ? { ...x, quantity: q } : x))); }} />
                    </TableCell>
                    <TableCell>{inr(l.price * l.quantity)}</TableCell>
                    <TableCell><Button type="button" variant="secondary" onClick={() => setLines((p) => p.filter((x) => !(x.service_id === l.service_id && x.source === l.source)))}>Remove</Button></TableCell>
                  </TableRow>
                ))}
              </Table>
              <div className="module-inline-actions" style={{ margin: "12px 0", flexWrap: "wrap", alignItems: "flex-end" }}>
                <div>
                  <div className="discount-head">
                    <span>Discount ({discountMode === "percent" ? "%" : "₹"})</span>
                    <DiscountToggle mode={discountMode} onChange={(m) => { setDiscountMode(m); setDiscount(""); }} />
                  </div>
                  <Input inputMode="decimal" aria-label="Discount" value={discount} onChange={(e) => setDiscount(cleanDiscount(e.target.value, discountMode))} style={{ width: 200 }} />
                </div>
                <label>Payment mode
                  <Select value={mode} onChange={(e) => setMode(e.target.value)}>
                    <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank">Bank</option>
                  </Select>
                </label>
                <label>Amount received (₹)<Input type="number" min="0" step="0.01" value={paidText} onChange={(e) => { setPaid(e.target.value); setPaidEdited(true); }} style={{ width: 160 }} /></label>
              </div>
              <p style={{ margin: "4px 0 12px" }}>Subtotal {inr(subtotal)} · Discount {inr(disc)} · <strong>Total {inr(total)}</strong> · Paid {inr(paidNum)} · Due {inr(due)}</p>
              <Button type="button" variant="primary" onClick={() => void submit()} disabled={!canEdit || saving || total <= 0 && subtotal <= 0}>{saving ? "Saving..." : "Generate Bill"}</Button>
            </>
          ) : <p className="muted">{patient ? "Select services to add to the bill." : "Find a patient to start billing."}</p>}
        </div>

        <div className="panel">
          <div className="module-panel-head"><h3>Recent Service Bills</h3></div>
          {bills.length === 0 ? <p className="muted">No service bills yet.</p> : (
            <Table className="module-table" aria-label="Recent service bills">
              <TableHead>
                <TableCell>Bill</TableCell><TableCell>Patient</TableCell><TableCell>Services</TableCell><TableCell>Total</TableCell><TableCell>Due</TableCell><TableCell>{" "}</TableCell>
              </TableHead>
              {bills.map((b) => (
                <TableRow key={b.id}>
                  <TableCell>{b.invoice_no}</TableCell>
                  <TableCell>{b.patient_name || b.patient_id}<br /><span className="muted">{b.patient_id}</span></TableCell>
                  <TableCell>{b.items.map((i) => `${i.service_name} ×${i.quantity}`).join(", ")}</TableCell>
                  <TableCell>{inr(b.total_amount)}</TableCell>
                  <TableCell>{inr(b.due_amount)}</TableCell>
                  <TableCell><Button type="button" variant="secondary" onClick={() => printBill(b)}>Print</Button></TableCell>
                </TableRow>
              ))}
            </Table>
          )}
        </div>
      </div>
    </section>
  );
}
