import { useState, type FormEvent } from "react";
import { apiFetch, reportError } from "../lib/api";
import { applyDiscount, cleanDiscount, type DiscountMode } from "../lib/discount";
import DiscountToggle from "./DiscountToggle";
import { Button, Input, Label, Modal } from "./ui";
import type { Notice } from "../types";
import type { Dispatch, SetStateAction } from "react";

type Props = {
  bill: any;
  onClose: () => void;
  onSaved: () => void;
  setNotice: Dispatch<SetStateAction<Notice | null>>;
};

const money = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** Corrects a bill's amounts. Only shown to logins with permission to edit bills. */
export default function EditBillModal({ bill, onClose, onSaved, setNotice }: Props) {
  const total = Number(bill.total_amount || 0);
  const [amount, setAmount] = useState(String(Number(bill.subtotal) || total + Number(bill.discount || 0) - Number(bill.tax || 0)));
  const [mode, setMode] = useState<DiscountMode>("flat");
  const [discount, setDiscount] = useState(String(Number(bill.discount || 0)));
  const [tax, setTax] = useState(String(Number(bill.tax || 0)));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const paid = Math.round((total - Number(bill.due_amount || 0)) * 100) / 100;
  const applied = applyDiscount(amount, mode, discount);
  const newTotal = Math.round((applied.net + (Number(tax) || 0)) * 100) / 100;
  const tooLow = newTotal < paid;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await apiFetch(`/api/billing/invoices/${bill.id ?? bill.invoice_id}/edit`, {
        method: "POST",
        body: JSON.stringify({ subtotal: applied.gross, discount: applied.discount, tax: Number(tax) || 0, reason: reason.trim() }),
      });
      setNotice({ type: "success", message: `Bill ${bill.invoice_no} updated.` });
      onSaved();
    } catch (e) {
      reportError(setNotice, e as { message?: string; status?: number }, "Unable to edit the bill.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Edit bill ${bill.invoice_no}`}>
      <form onSubmit={save} style={{ display: "grid", gap: 12 }}>
        <Label>Amount before discount (₹)<Input inputMode="decimal" value={amount} onChange={(e) => setAmount(cleanDiscount(e.target.value, "flat"))} required /></Label>
        <div>
          <div className="discount-head">
            <span>Discount ({mode === "percent" ? "%" : "₹"})</span>
            <DiscountToggle mode={mode} onChange={(m) => { setMode(m); setDiscount(""); }} />
          </div>
          <Input inputMode="decimal" aria-label="Discount" value={discount} onChange={(e) => setDiscount(cleanDiscount(e.target.value, mode))} />
        </div>
        <Label>Tax (₹)<Input inputMode="decimal" value={tax} onChange={(e) => setTax(cleanDiscount(e.target.value, "flat"))} /></Label>
        <p style={{ margin: 0 }}>New total <strong>{money(newTotal)}</strong> · Already paid {money(paid)} · Balance <strong>{money(Math.max(newTotal - paid, 0))}</strong></p>
        {tooLow && <p role="alert" style={{ margin: 0, color: "#b91c1c" }}>The new total cannot be less than the amount already paid. Raise a refund first.</p>}
        <Label>Reason for the change<Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required /></Label>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={saving || tooLow || !reason.trim()}>{saving ? "Saving..." : "Save bill"}</Button>
        </div>
      </form>
    </Modal>
  );
}
