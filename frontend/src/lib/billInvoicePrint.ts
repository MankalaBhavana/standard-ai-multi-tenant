/** The bill layout used in Bills & Payments: patient block, numbered items, totals, amount received and payments. */

type Bill = Record<string, any>;
type Patient = Record<string, any> | null | undefined;

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const money = (n: unknown) => `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const MODULE_LABEL: Record<string, string> = { OP: "Doctor Consultation", IP: "Inpatient Charges", PHARMACY: "Pharmacy", LAB: "Lab & Diagnostics", DIAGNOSTICS: "Lab & Diagnostics", RADIOLOGY: "Imaging" };

function when(value?: string | null): string {
  if (!value) return "—";
  const d = new Date(String(value).replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? String(value).slice(0, 16) : d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export const BILL_INVOICE_CSS = `
  .bi{font-family:Arial,Helvetica,sans-serif;color:#0f172a;font-size:13px;page-break-inside:avoid}
  .bi + .bi{page-break-before:always;margin-top:0}
  .bi-info{display:grid;grid-template-columns:repeat(3,1fr);border:1px solid #cbd5e1}
  .bi-info>div{padding:8px 12px;border-bottom:1px solid #cbd5e1}
  .bi-info>div:nth-last-child(-n+3){border-bottom:0}
  .bi-info small{display:block;color:#64748b;font-size:11px}
  .bi-info b{font-size:15px}
  table.bi-t{width:100%;border-collapse:collapse;margin-top:14px}
  .bi-t th{background:#e8eef3;text-align:left;font-size:11px;text-transform:uppercase;padding:8px 10px;border-bottom:2px solid #0f172a}
  .bi-t td{padding:9px 10px;border-bottom:1px solid #e2e8f0}
  .bi-t .r{text-align:right}
  table.bi-tot{margin:10px 0 0 auto;width:55%;border-collapse:collapse}
  .bi-tot td{padding:5px 10px;text-align:right}
  .bi-tot td:first-child{color:#334155}
  .bi-tot .net td{font-size:16px;font-weight:700;color:#0f172a}
  .bi-tot .due td{border-top:2px solid #0f172a;font-weight:700;padding-top:8px}
  .bi-recv{margin:14px 0 4px;font-size:14px}
  .bi h4{margin:14px 0 0;font-size:14px}
  .bi-foot{margin-top:12px;color:#475569;font-size:12px}
`;

type Line = { name: string; quantity?: number; amount: number; billNo?: string };

/** The item lines of one bill; a bill with no stored items prints as one line named after its module. */
export function billLines(bill: Bill): Line[] {
  const items: Line[] = (bill.items || []).map((i: any) => ({ name: String(i.name ?? i.service_name ?? "Item"), quantity: Number(i.quantity) || 1, amount: Number(i.amount) || 0 }));
  if (items.length) return items;
  const total = Number(bill.total_amount ?? bill.net_bill ?? 0);
  return [{ name: MODULE_LABEL[String(bill.module || "").toUpperCase()] || `${bill.module || "Hospital"} charges`, quantity: 1, amount: Number(bill.subtotal) || total + Number(bill.discount || 0) - Number(bill.tax || 0) }];
}

export function billInvoiceBodyHtml(bill: Bill, patient: Patient, billNoLabel?: string): string {
  const total = Number(bill.total_amount ?? bill.net_bill ?? 0);
  const paid = Number(bill.paid_amount ?? bill.applied ?? 0);
  const due = Number(bill.due_amount ?? bill.balance ?? 0);
  const discount = Number(bill.discount || 0);
  const tax = Number(bill.tax || 0);
  const lines: Line[] = bill.__lines || billLines(bill);
  const gross = lines.reduce((a, l) => a + l.amount, 0);
  const payments: any[] = bill.payments || [];
  const mode = bill.payment_mode || payments[0]?.payment_mode || "";
  const status = String(bill.payment_status || (due > 0 ? "due" : "paid")).toUpperCase();
  const ageSex = `${patient?.age != null ? `${patient.age} Y` : "—"} / ${patient?.gender || "—"}`;

  const rows = lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.name)}${(l.quantity || 1) > 1 ? ` × ${l.quantity}` : ""}${l.billNo ? `<small style="color:#64748b;margin-left:8px">${esc(l.billNo)}</small>` : ""}</td><td class="r">${money(l.amount)}</td></tr>`).join("");
  const payRows = payments.map((p) => `<tr><td><b>${esc(p.receipt_no || "—")}</b></td><td>${esc(when(p.created_at))}</td><td>${esc(String(p.payment_mode || "").replace(/^./, (c: string) => c.toUpperCase()))}</td><td>${esc(p.reference || "—")}</td><td class="r">${money(p.amount)}</td></tr>`).join("");

  return `<section class="bi">
    <div class="bi-info">
      <div><small>Patient</small><b>${esc(patient?.name || bill.patient_name || "—")}</b></div>
      <div><small>Patient ID</small><b>${esc(patient?.patient_id || bill.patient_id || "—")}</b></div>
      <div><small>Age / Sex</small><b>${esc(ageSex)}</b></div>
      <div><small>Bill no</small><b>${esc(billNoLabel || bill.invoice_no || `INV-${bill.id}`)}</b></div>
      <div><small>Referred by</small><b>${esc(bill.referral_source || bill.doctor_name || "Self")}</b></div>
      <div><small>Mobile</small><b>${esc(patient?.phone || "—")}</b></div>
    </div>
    <table class="bi-t"><thead><tr><th style="width:50px">#</th><th>Description</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>
    <table class="bi-tot">
      <tr><td>Gross</td><td>${money(gross)}</td></tr>
      ${discount > 0 ? `<tr><td>Discount</td><td>-${money(discount)}</td></tr>` : ""}
      ${tax > 0 ? `<tr><td>Tax</td><td>${money(tax)}</td></tr>` : ""}
      <tr class="net"><td>Net total</td><td>${money(total)}</td></tr>
      <tr><td>Received</td><td>${money(paid)}</td></tr>
      <tr class="due"><td>Balance due</td><td>${money(due)}</td></tr>
    </table>
    ${paid > 0 ? `<div class="bi-recv"><b>Amount received:</b> ${money(paid)}${mode ? ` by ${esc(String(mode).replace(/^./, (c: string) => c.toUpperCase()))}` : ""}</div>` : ""}
    ${payments.length ? `<h4>Payments</h4><table class="bi-t"><thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th>Reference</th><th class="r">Amount</th></tr></thead><tbody>${payRows}</tbody></table>` : ""}
    <div class="bi-foot">Status: <b>${esc(status)}</b> · This is a computer-generated document.</div>
  </section>`;
}

/** A printable document holding one bill, or one bill per page. */
export function billInvoiceDocumentHtml(bills: Bill[], patient: Patient): string {
  return `<html><head><title>Bill</title><style>${BILL_INVOICE_CSS}</style></head><body data-hospai-hide-report-row>${bills.map((b) => billInvoiceBodyHtml(b, patient)).join("")}</body></html>`;
}

/** Every bill of the visit on one page: one patient block, all items in one list, combined totals and payments. */
export function billInvoiceCombinedHtml(bills: Bill[], patient: Patient): string {
  if (bills.length === 1) return billInvoiceDocumentHtml(bills, patient);
  const sum = (f: (b: Bill) => unknown) => bills.reduce((a, b) => a + (Number(f(b)) || 0), 0);
  const refs = Array.from(new Set(bills.map((b) => b.referral_source || b.doctor_name).filter(Boolean)));
  const combined: Bill = {
    id: "all",
    __lines: bills.flatMap((b) => billLines(b).map((l) => ({ ...l, billNo: b.invoice_no }))),
    total_amount: sum((b) => b.total_amount ?? b.net_bill),
    paid_amount: sum((b) => b.paid_amount ?? b.applied),
    due_amount: sum((b) => b.due_amount ?? b.balance),
    discount: sum((b) => b.discount),
    tax: sum((b) => b.tax),
    referral_source: refs.join(", ") || "Self",
    payments: bills.flatMap((b) => b.payments || []).sort((x: any, y: any) => String(x.created_at || "").localeCompare(String(y.created_at || ""))),
    payment_mode: Array.from(new Set(bills.map((b) => b.payment_mode).filter(Boolean))).join(", "),
  };
  combined.payment_status = combined.due_amount > 0 ? "due" : "paid";
  return `<html><head><title>Bills</title><style>${BILL_INVOICE_CSS}</style></head><body data-hospai-hide-report-row>${billInvoiceBodyHtml(combined, patient, `${bills.length} bills`)}</body></html>`;
}
