import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { apiFetch, reportError } from "../../lib/api";
import type { Notice } from "../../types";
import { ConfirmDialog } from "../../components/ui";

export type SalaryEntry = { id: number; doctor_name: string; amount: number; payment_mode: string; reference: string; paid_date: string };

type Props = {
  doctorName: string;
  month: string;
  monthLabel: string;
  entries: SalaryEntry[];
  lastAmount: number | null;
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  onSaved: () => void;
};

const money = (n: number) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const today = () => new Date().toLocaleDateString("en-CA");
const star = <span style={{ color: "#ef4444" }} aria-hidden="true"> *</span>;

/** Salary the hospital pays the selected doctor for the month: what has been recorded, and a form to record more. */
export default function DoctorSalaryCard({ doctorName, month, monthLabel, entries, lastAmount, setNotice, onSaved }: Props) {
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState("");
  const [reference, setReference] = useState("");
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<SalaryEntry | null>(null);
  const total = entries.reduce((sum, e) => sum + e.amount, 0);

  // Suggest last time's salary, unless this month already has an entry (to avoid paying twice by habit).
  useEffect(() => {
    setAmount(entries.length === 0 && lastAmount ? String(lastAmount) : "");
    setMode("");
    setReference("");
  }, [doctorName, month, entries.length, lastAmount]);

  const save = async () => {
    const value = Number(amount);
    if (!(value > 0)) {
      setNotice({ type: "warning", message: "Enter the salary amount." });
      return;
    }
    if (!mode) {
      setNotice({ type: "warning", message: "Please select a payment mode." });
      return;
    }
    setBusy(true);
    try {
      await apiFetch("/api/billing/doctor-payouts/salary", {
        method: "POST",
        body: JSON.stringify({ doctor_name: doctorName, month, amount: value, payment_mode: mode, reference, paid_date: date }),
      });
      setNotice({ type: "success", message: `Salary of ₹${money(value)} recorded for ${doctorName}.` });
      onSaved();
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number }, "Could not record the salary.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await apiFetch(`/api/billing/doctor-payouts/salary/${removing.id}`, { method: "DELETE" });
      setRemoving(null);
      setNotice({ type: "success", message: "Salary entry removed." });
      onSaved();
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number }, "Could not remove the entry.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="billing-card">
      <div className="billing-card-header">
        <h2 className="billing-card-title">Salary</h2>
        <span style={{ fontSize: "0.8rem", color: "#64748b" }}>{doctorName} · {monthLabel}</span>
      </div>
      <div className="billing-card-body">
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: "0.9rem" }}>
          <span style={{ color: "#64748b" }}>Salary paid this month</span>
          <strong>₹{money(total)}</strong>
        </div>
        {entries.map((e) => (
          <div key={e.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", fontSize: "0.8rem", padding: "4px 0", borderTop: "1px solid #f1f5f9" }}>
            <span>{e.paid_date} · {e.payment_mode}{e.reference ? ` · ${e.reference}` : ""}</span>
            <span style={{ display: "inline-flex", gap: 10, alignItems: "center", whiteSpace: "nowrap" }}>
              <strong>₹{money(e.amount)}</strong>
              <button type="button" onClick={() => setRemoving(e)} style={{ background: "none", border: "none", color: "#b91c1c", cursor: "pointer", padding: 0, fontSize: "0.78rem" }}>Remove</button>
            </span>
          </div>
        ))}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0 10px", marginTop: 10 }}>
          <div className="billing-form-group">
            <label className="billing-form-label" htmlFor="salary-amount">Salary amount (₹){star}</label>
            <input id="salary-amount" type="number" min="0" step="0.01" className="billing-form-input" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="billing-form-group">
            <label className="billing-form-label" htmlFor="salary-mode">Payment mode{star}</label>
            <select id="salary-mode" className="billing-form-input" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="">Select</option>
              <option value="Bank transfer">Bank transfer</option>
              <option value="Cash">Cash</option>
              <option value="Cheque">Cheque</option>
              <option value="UPI">UPI</option>
            </select>
          </div>
          <div className="billing-form-group">
            <label className="billing-form-label" htmlFor="salary-date">Payment date</label>
            <input id="salary-date" type="date" max={today()} className="billing-form-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="billing-form-group">
            <label className="billing-form-label" htmlFor="salary-ref">Reference</label>
            <input id="salary-ref" type="text" maxLength={200} className="billing-form-input" value={reference} onChange={(e) => setReference(e.target.value)} />
          </div>
        </div>
        <button type="button" className="billing-btn-outline" onClick={() => void save()} disabled={busy} style={{ width: "100%", justifyContent: "center" }}>
          {busy ? "Saving..." : "Record salary"}
        </button>
      </div>
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        onConfirm={() => void remove()}
        loading={busy}
        title="Remove salary entry?"
        description={removing ? `Remove the ₹${money(removing.amount)} salary entry dated ${removing.paid_date} for ${doctorName}?` : ""}
        confirmLabel="Remove"
      />
    </div>
  );
}
