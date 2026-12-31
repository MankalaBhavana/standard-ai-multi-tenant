import { useEffect, useState, useMemo } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Button, Input, Modal } from "../../components/ui";
import { apiFetch, reportError } from "../../lib/api";
import { downloadCsv } from "../../lib/csvExport";
import type { Notice } from "../../types";
import PhoneInput from "../../components/PhoneInput";
import { formatPhone, splitStoredPhone, validateMobileByCountry } from "../../lib/phone";

type Props = {
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  onNavigate: (pageId: string) => void;
};

type Supplier = {
  id: number;
  supplier_name: string;
  contact_person?: string;
  phone?: string;
  phone_country_code?: string | null;
  email?: string;
  gst_number?: string;
  drug_license_no?: string;
  address?: string;
  status: "active" | "inactive";
  credit_limit?: number;
  payment_terms?: string;
};

type SupplierPayment = {
  id: number;
  amount: number;
  payment_date: string;
  payment_mode: string;
  invoice_ref?: string | null;
  notes?: string | null;
  created_by?: string | null;
};

type SupplierDelivery = {
  grn_id: number;
  grn_no?: string | null;
  invoice_no?: string | null;
  date: string;
  medicine_name: string;
  quantity: number;
  free_qty: number;
  total_cost: number;
};

type SupplierLedger = {
  supplier: Supplier;
  total_purchases: number;
  total_paid: number;
  outstanding: number;
  advance: number;
  purchases: any[];
  deliveries: SupplierDelivery[];
  payments: SupplierPayment[];
};

const PAYMENT_MODE_LABELS: Record<string, string> = {
  bank_transfer: "Bank Transfer",
  cheque: "Cheque",
  upi: "UPI",
  cash: "Cash",
  card: "Card",
};
const inr = (n: number | null | undefined) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function PharmacySuppliers({ setNotice, onNavigate }: Props) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Add / Edit Supplier Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [formName, setFormName] = useState("");
  const [formContact, setFormContact] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formPhoneCode, setFormPhoneCode] = useState("+91");
  const [formEmail, setFormEmail] = useState("");
  const [formGst, setFormGst] = useState("");
  const [formDrugLic, setFormDrugLic] = useState("");
  const [formAddress, setFormAddress] = useState("");
  const [submittingForm, setSubmittingForm] = useState(false);

  // Selected Supplier Ledger Modal / View
  const [ledgerModalOpen, setLedgerModalOpen] = useState(false);
  const [selectedLedger, setSelectedLedger] = useState<SupplierLedger | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  // Record Payment Modal
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [payAmount, setPayAmount] = useState<string>("");
  const [payMode, setPayMode] = useState("");
  const [payRef, setPayRef] = useState("");
  const [payRemarks, setPayRemarks] = useState("");
  const [payDate, setPayDate] = useState(() => new Date().toLocaleDateString("en-CA"));
  const [savingPayment, setSavingPayment] = useState(false);

  // Load suppliers
  const loadSuppliers = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ suppliers: Supplier[] }>("/api/pharmacy/suppliers");
      if (res?.suppliers) {
        setSuppliers(res.suppliers);
      }
    } catch (err) {
      reportError(setNotice, err as any, "Failed to load suppliers");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSuppliers();
  }, []);

  // Filter suppliers
  const filteredSuppliers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter((s) =>
      s.supplier_name.toLowerCase().includes(q) ||
      (s.contact_person || "").toLowerCase().includes(q) ||
      (s.phone || "").toLowerCase().includes(q) ||
      (s.gst_number || "").toLowerCase().includes(q)
    );
  }, [suppliers, searchQuery]);

  const handleExportSuppliersCsv = () => {
    downloadCsv(
      "pharmacy_suppliers.csv",
      ["Supplier Name", "Contact Person", "Phone", "Email", "GST Number", "Drug License No", "Status", "Credit Limit", "Payment Terms"],
      filteredSuppliers.map((s) => [
        s.supplier_name, s.contact_person || "", s.phone || "", s.email || "",
        s.gst_number || "", s.drug_license_no || "", s.status, s.credit_limit ?? "", s.payment_terms || "",
      ])
    );
  };

  // Open Add Modal
  const handleOpenAdd = () => {
    setEditingSupplier(null);
    setFormName("");
    setFormContact("");
    setFormPhone("");
    setFormPhoneCode("+91");
    setFormEmail("");
    setFormGst("");
    setFormDrugLic("");
    setFormAddress("");
    setModalOpen(true);
  };

  // Open Edit Modal
  const handleOpenEdit = (s: Supplier) => {
    setEditingSupplier(s);
    setFormName(s.supplier_name);
    setFormContact(s.contact_person || "");
    setFormPhone(splitStoredPhone(s.phone, s.phone_country_code).value);
    setFormPhoneCode(splitStoredPhone(s.phone, s.phone_country_code).countryCode);
    setFormEmail(s.email || "");
    setFormGst(s.gst_number || "");
    setFormDrugLic(s.drug_license_no || "");
    setFormAddress(s.address || "");
    setModalOpen(true);
  };

  // Save Supplier (Create or Update)
  const handleSaveSupplier = async () => {
    if (!formName.trim()) {
      setNotice({ type: "warning", message: "Supplier Name is required." });
      return;
    }
    const phoneError = validateMobileByCountry(formPhone, formPhoneCode, false);
    if (phoneError) {
      setNotice({ type: "warning", message: phoneError });
      return;
    }

    setSubmittingForm(true);
    try {
      const payload = {
        supplier_name: formName,
        contact_person: formContact,
        phone: formPhone,
        phone_country_code: formPhone ? formPhoneCode : null,
        email: formEmail,
        gst_number: formGst,
        drug_license_no: formDrugLic,
        address: formAddress,
        status: "active",
      };

      if (editingSupplier) {
        await apiFetch(`/api/pharmacy/suppliers/${editingSupplier.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        setNotice({ type: "success", message: `Supplier ${formName} updated.` });
      } else {
        await apiFetch("/api/pharmacy/suppliers", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setNotice({ type: "success", message: `Supplier ${formName} added.` });
      }

      setModalOpen(false);
      void loadSuppliers();
    } catch (err) {
      reportError(setNotice, err as any, "Failed to save supplier");
    } finally {
      setSubmittingForm(false);
    }
  };

  // Open Supplier Ledger
  const handleOpenLedger = async (supplierId: number) => {
    setLedgerLoading(true);
    setLedgerModalOpen(true);
    try {
      const res = await apiFetch<SupplierLedger>(`/api/pharmacy/suppliers/${supplierId}/ledger`);
      setSelectedLedger(res);
      setPayAmount(res.outstanding && res.outstanding > 0 ? String(res.outstanding) : "");
    } catch (err) {
      reportError(setNotice, err as any, "Failed to load supplier ledger");
    } finally {
      setLedgerLoading(false);
    }
  };

  // Record Payment: saved on the server (vendor_payments), then the ledger is re-read from it.
  const handleRecordPayment = async () => {
    const supplierId = selectedLedger?.supplier?.id;
    const amountNum = parseFloat(payAmount) || 0;
    if (!supplierId) return;
    if (amountNum <= 0) {
      setNotice({ type: "warning", message: "Payment amount must be greater than 0" });
      return;
    }
    if (!payMode) {
      setNotice({ type: "warning", message: "Please select a payment mode." });
      return;
    }
    if (savingPayment) return;
    setSavingPayment(true);
    try {
      const res = await apiFetch<{ ledger: SupplierLedger }>(`/api/pharmacy/suppliers/${supplierId}/payments`, {
        method: "POST",
        body: JSON.stringify({
          amount: amountNum,
          payment_mode: payMode,
          payment_date: payDate,
          reference: payRef.trim() || undefined,
          notes: payRemarks.trim() || undefined,
        }),
      });
      setSelectedLedger(res.ledger);
      setPaymentModalOpen(false);
      setPayRef("");
      setPayRemarks("");
      setNotice({
        type: "success",
        message: `Payment of ${inr(amountNum)} to ${res.ledger.supplier.supplier_name} recorded via ${PAYMENT_MODE_LABELS[payMode] || payMode}.${
          res.ledger.advance > 0 ? ` Advance credit: ${inr(res.ledger.advance)}.` : ` Outstanding: ${inr(res.ledger.outstanding)}.`
        }`,
      });
    } catch (err) {
      reportError(setNotice, err as any, "Could not record the payment");
    } finally {
      setSavingPayment(false);
    }
  };

  return (
    <div className="pharmacy-theme-page" style={{ padding: "1.5rem", maxWidth: "1400px", margin: "0 auto" }}>
      {/* Topbar / Breadcrumbs */}
      <div className="pharmacy-topbar" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1.25rem", flexWrap: "wrap", gap: "1rem" }}>
        <div>
          <div className="pharmacy-breadcrumb" style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.875rem", color: "#64748b", marginBottom: "4px" }}>
            <span style={{ cursor: "pointer", color: "#3b82f6", fontWeight: 600 }} onClick={() => window.history.back()}>HospAI</span>
            <span>/</span>
            <span style={{ cursor: "pointer", color: "#1B3B5A", fontWeight: 600 }} onClick={() => onNavigate("pharmacy-overview")}>Pharmacy</span>
            <span>/</span>
            <span style={{ color: "#0f172a", fontWeight: 700 }}>Suppliers</span>
          </div>
          <h1 style={{ fontSize: "24px", fontWeight: 700, color: "#0f172a", margin: 0, lineHeight: 1.25 }}>Suppliers</h1>
          <p style={{ fontSize: "13.5px", color: "#64748b", margin: "4px 0 0" }}>Manage pharmaceutical suppliers, contact details, and payment ledgers.</p>
        </div>

        <div style={{ display: "flex", gap: "0.5rem" }}>
          <Button
            type="button"
            className="primary"
            style={{ background: "#1B3B5A", borderColor: "#1B3B5A" }}
            onClick={handleOpenAdd}
          >
            + Add Supplier
          </Button>
          <Button type="button" variant="secondary" onClick={() => void loadSuppliers()}>
            Refresh
          </Button>
        </div>
      </div>

      {/* Main Table Card */}
      <div style={{ background: "#ffffff", borderRadius: "10px", padding: "1.25rem", border: "1px solid #e2e8f0", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem", flexWrap: "wrap", gap: "0.75rem" }}>
          <div style={{ width: "100%", maxWidth: "320px", flex: "1 1 220px", minWidth: 0 }}>
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search suppliers by name, phone, or GST..."
            />
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px" }}>
            <span style={{ fontSize: "0.85rem", color: "#64748b" }}>
              Showing {filteredSuppliers.length} suppliers
            </span>
            <Button type="button" variant="secondary" onClick={handleExportSuppliersCsv} disabled={filteredSuppliers.length === 0}>
              Export CSV
            </Button>
          </div>
        </div>

        {filteredSuppliers.length > 0 ? (
          <div style={{ overflowX: "auto" }}>
            <table className="pharmacy-data-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.875rem" }}>
              <thead>
                <tr style={{ borderBottom: "2px solid #e2e8f0", textAlign: "left", color: "#64748b" }}>
                  <th style={{ padding: "0.6rem 0.75rem" }}>Supplier Name</th>
                  <th style={{ padding: "0.6rem 0.75rem" }}>Contact Person</th>
                  <th style={{ padding: "0.6rem 0.75rem" }}>Phone / Mobile</th>
                  <th style={{ padding: "0.6rem 0.75rem" }}>GST Number</th>
                  <th style={{ padding: "0.6rem 0.75rem" }}>Status</th>
                  <th style={{ padding: "0.6rem 0.75rem", textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredSuppliers.map((s) => (
                  <tr key={s.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                    <td style={{ padding: "0.6rem 0.75rem", fontWeight: 700, color: "#0f172a" }}>
                      {s.supplier_name}
                    </td>
                    <td style={{ padding: "0.6rem 0.75rem", color: "#475569" }}>
                      {s.contact_person || "-"}
                    </td>
                    <td style={{ padding: "0.6rem 0.75rem", color: "#475569" }}>
                      {formatPhone(s.phone_country_code, s.phone) || s.phone || "-"}
                    </td>
                    <td style={{ padding: "0.6rem 0.75rem", color: "#64748b", fontFamily: "monospace" }}>
                      {s.gst_number || "-"}
                    </td>
                    <td style={{ padding: "0.6rem 0.75rem" }}>
                      <span
                        style={{
                          padding: "2px 8px",
                          borderRadius: "10px",
                          fontSize: "0.75rem",
                          fontWeight: 700,
                          background: s.status === "active" ? "#dcfce7" : "#f1f5f9",
                          color: s.status === "active" ? "#166534" : "#64748b",
                        }}
                      >
                        {s.status}
                      </span>
                    </td>
                    <td style={{ padding: "0.6rem 0.75rem", textAlign: "right" }}>
                      <div style={{ display: "inline-flex", gap: "0.5rem" }}>
                        <Button
                          type="button"
                          variant="secondary"
                          style={{ padding: "2px 10px", fontSize: "0.78rem" }}
                          onClick={() => void handleOpenLedger(s.id)}
                        >
                          View Ledger
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          style={{ padding: "2px 10px", fontSize: "0.78rem" }}
                          onClick={() => handleOpenEdit(s)}
                        >
                          Edit
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ textAlign: "center", padding: "2.5rem", color: "#94a3b8" }}>
            <p style={{ margin: 0, fontSize: "0.95rem" }}>No suppliers found.</p>
            <Button
              type="button"
              className="primary"
              style={{ marginTop: "1rem", background: "#1B3B5A", borderColor: "#1B3B5A" }}
              onClick={handleOpenAdd}
            >
              + Add First Supplier
            </Button>
          </div>
        )}
      </div>

      {/* Add / Edit Supplier Modal */}
      {modalOpen && (
        <Modal open={modalOpen} onClose={() => setModalOpen(false)}>
          <div style={{ padding: "1.5rem", maxWidth: "550px" }}>
            <h3 style={{ margin: "0 0 0.5rem 0", color: "#0f172a" }}>
              {editingSupplier ? `Edit Supplier: ${editingSupplier.supplier_name}` : "Add New Pharmaceutical Supplier"}
            </h3>
            <p style={{ margin: "0 0 1rem 0", fontSize: "0.85rem", color: "#64748b" }}>
              Compliant GST and drug license details for procurement invoices and GRN inwarding.
            </p>

            <div className="resp-grid-2" style={{ gap: "1rem", marginBottom: "1rem" }}>
              <div style={{ gridColumn: "1 / -1" }}>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Supplier / Agency Name <span className="required-star">*</span>:
                </label>
                <Input
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g. Apollo Medico Distributors"
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Contact Person:
                </label>
                <Input
                  value={formContact}
                  onChange={(e) => setFormContact(e.target.value)}
                  placeholder="Manager / Sales Exec"
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Mobile / Phone:
                </label>
                <PhoneInput
                  countryCode={formPhoneCode}
                  value={formPhone}
                  onChange={({ countryCode, value }) => { setFormPhoneCode(countryCode); setFormPhone(value); }}
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  GST Number:
                </label>
                <Input
                  value={formGst}
                  onChange={(e) => setFormGst(e.target.value)}
                  placeholder="22AAAAA0000A1Z5"
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Drug License No:
                </label>
                <Input
                  value={formDrugLic}
                  onChange={(e) => setFormDrugLic(e.target.value)}
                  placeholder="DL-09876"
                />
              </div>

              <div style={{ gridColumn: "1 / -1" }}>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Address:
                </label>
                <Input
                  value={formAddress}
                  onChange={(e) => setFormAddress(e.target.value)}
                  placeholder="Warehouse / Office address"
                />
              </div>
            </div>

            <div className="hosp-revenue-pop-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", justifyContent: "flex-end" }}>
              <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="primary"
                style={{ background: "#1B3B5A", borderColor: "#1B3B5A", fontWeight: 700 }}
                disabled={submittingForm}
                onClick={handleSaveSupplier}
              >
                {submittingForm ? "Saving..." : "Save Supplier"}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Supplier Ledger Modal */}
      {ledgerModalOpen && (
        <Modal open={ledgerModalOpen} onClose={() => setLedgerModalOpen(false)}>
          <div style={{ padding: "1.5rem", maxWidth: "750px" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1rem" }}>
              <div>
                <h3 style={{ margin: "0 0 2px 0", color: "#0f172a" }}>
                  Supplier Financial Ledger: {selectedLedger?.supplier?.supplier_name || "Supplier"}
                </h3>
                <span style={{ fontSize: "0.825rem", color: "#64748b" }}>
                  GST: {selectedLedger?.supplier?.gst_number || "N/A"} · Contact: {selectedLedger?.supplier?.phone || "N/A"}
                </span>
              </div>
              <Button
                type="button"
                className="primary"
                style={{ background: "#1B3B5A", borderColor: "#1B3B5A", padding: "4px 12px", fontSize: "0.8rem" }}
                onClick={() => {
                  setPayAmount(selectedLedger && selectedLedger.outstanding > 0 ? String(selectedLedger.outstanding) : "");
                  setPayRef("");
                  setPayRemarks("");
                  setPayDate(new Date().toLocaleDateString("en-CA"));
                  setPaymentModalOpen(true);
                }}
              >
                + Record Payment
              </Button>
            </div>

            {/* Financial Balance Summary */}
            <div className="resp-grid-3" style={{ gap: "1rem", marginBottom: "1.5rem" }}>
              <div style={{ background: "#f8fafc", padding: "0.85rem", borderRadius: "8px", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "0.75rem", color: "#64748b", fontWeight: 600 }}>Total Inward Purchases</div>
                <div style={{ fontSize: "1.3rem", fontWeight: 800, color: "#0f172a" }}>
                  {inr(selectedLedger?.total_purchases)}
                </div>
              </div>
              <div style={{ background: "#f0fdf4", padding: "0.85rem", borderRadius: "8px", border: "1px solid #bbf7d0" }}>
                <div style={{ fontSize: "0.75rem", color: "#166534", fontWeight: 600 }}>Total Payments Made</div>
                <div style={{ fontSize: "1.3rem", fontWeight: 800, color: "#16a34a" }}>
                  {inr(selectedLedger?.total_paid)}
                </div>
              </div>
              <div style={{ background: "#fef2f2", padding: "0.85rem", borderRadius: "8px", border: "1px solid #fecaca" }}>
                <div style={{ fontSize: "0.75rem", color: "#991b1b", fontWeight: 600 }}>Outstanding Balance</div>
                <div style={{ fontSize: "1.3rem", fontWeight: 800, color: "#dc2626" }}>
                  {inr(selectedLedger?.outstanding)}
                </div>
              </div>
            </div>
            {(selectedLedger?.advance || 0) > 0 && (
              <div style={{ margin: "-0.75rem 0 1.25rem", fontSize: "0.8rem", color: "#166534", background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: "8px", padding: "0.5rem 0.75rem" }}>
                Paid more than purchased so far: <strong>{inr(selectedLedger?.advance)}</strong> is held as an advance credit with this supplier.
              </div>
            )}

            {/* Payments made to this supplier */}
            <h4 style={{ margin: "0 0 0.5rem 0", fontSize: "0.95rem", color: "#0f172a" }}>Payments Made</h4>
            <div style={{ maxHeight: "180px", overflowY: "auto", overflowX: "auto", marginBottom: "1.25rem" }}>
              <table className="pharmacy-data-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.8rem" }}>
                <thead>
                  <tr style={{ borderBottom: "1.5px solid #e2e8f0", textAlign: "left", color: "#64748b" }}>
                    <th style={{ padding: "0.4rem" }}>Date</th>
                    <th style={{ padding: "0.4rem" }}>Mode</th>
                    <th style={{ padding: "0.4rem" }}>Reference</th>
                    <th style={{ padding: "0.4rem" }}>By</th>
                    <th style={{ padding: "0.4rem", textAlign: "right" }}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedLedger?.payments && selectedLedger.payments.length > 0 ? (
                    selectedLedger.payments.map((pay) => (
                      <tr key={pay.id} style={{ borderBottom: "1px solid #f1f5f9" }} title={pay.notes || undefined}>
                        <td style={{ padding: "0.4rem", color: "#64748b" }}>{pay.payment_date}</td>
                        <td style={{ padding: "0.4rem" }}>{PAYMENT_MODE_LABELS[pay.payment_mode] || pay.payment_mode}</td>
                        <td style={{ padding: "0.4rem" }}>{pay.invoice_ref || "-"}</td>
                        <td style={{ padding: "0.4rem", color: "#64748b" }}>{pay.created_by || "-"}</td>
                        <td style={{ padding: "0.4rem", textAlign: "right", fontWeight: 700, color: "#16a34a" }}>{inr(pay.amount)}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={5} style={{ padding: "1rem", textAlign: "center", color: "#94a3b8" }}>
                        No payments recorded for this supplier yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Recent Orders / GRNs */}
            <h4 style={{ margin: "0 0 0.5rem 0", fontSize: "0.95rem", color: "#0f172a" }}>
              Recent Purchase Orders & Deliveries
            </h4>
            <div style={{ maxHeight: "250px", overflowY: "auto", overflowX: "auto" }}>
              <table className="pharmacy-data-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.8rem" }}>
                <thead>
                  <tr style={{ borderBottom: "1.5px solid #e2e8f0", textAlign: "left", color: "#64748b" }}>
                    <th style={{ padding: "0.4rem" }}>Date</th>
                    <th style={{ padding: "0.4rem" }}>Medicine</th>
                    <th style={{ padding: "0.4rem", textAlign: "center" }}>Qty</th>
                    <th style={{ padding: "0.4rem", textAlign: "right" }}>Total Cost</th>
                    <th style={{ padding: "0.4rem" }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(selectedLedger?.purchases || []).filter((p) => p.status === "ordered").length > 0 ||
                  (selectedLedger?.deliveries || []).length > 0 ? (
                    <>
                      {(selectedLedger?.purchases || [])
                        .filter((p) => p.status === "ordered")
                        .map((p) => (
                          <tr key={`po-${p.id}`} style={{ borderBottom: "1px solid #f1f5f9" }}>
                            <td style={{ padding: "0.4rem", color: "#64748b" }}>
                              {p.created_at ? new Date(p.created_at).toLocaleDateString() : "-"}
                            </td>
                            <td style={{ padding: "0.4rem", fontWeight: 600 }}>{p.medicine_name}</td>
                            <td style={{ padding: "0.4rem", textAlign: "center" }}>{p.quantity}</td>
                            <td style={{ padding: "0.4rem", textAlign: "right", color: "#94a3b8" }}>not billed yet</td>
                            <td style={{ padding: "0.4rem", color: "#b45309" }}>Ordered</td>
                          </tr>
                        ))}
                      {(selectedLedger?.deliveries || []).map((d, i) => (
                        <tr key={`grn-${d.grn_id}-${i}`} style={{ borderBottom: "1px solid #f1f5f9" }} title={d.invoice_no ? `Invoice ${d.invoice_no}` : undefined}>
                          <td style={{ padding: "0.4rem", color: "#64748b" }}>{d.date}</td>
                          <td style={{ padding: "0.4rem", fontWeight: 600 }}>{d.medicine_name}</td>
                          <td style={{ padding: "0.4rem", textAlign: "center" }}>{d.quantity}{d.free_qty ? ` +${d.free_qty} free` : ""}</td>
                          <td style={{ padding: "0.4rem", textAlign: "right", fontWeight: 700 }}>{inr(d.total_cost)}</td>
                          <td style={{ padding: "0.4rem", color: "#15803d" }}>Received{d.grn_no ? ` · ${d.grn_no.slice(0, 12)}` : ""}</td>
                        </tr>
                      ))}
                    </>
                  ) : (
                    <tr>
                      <td colSpan={5} style={{ padding: "1.5rem", textAlign: "center", color: "#94a3b8" }}>
                        No orders recorded for this supplier.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "1.5rem" }}>
              <Button type="button" variant="secondary" onClick={() => setLedgerModalOpen(false)}>
                Close
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Record Payment Modal */}
      {paymentModalOpen && (
        <Modal open={paymentModalOpen} onClose={() => setPaymentModalOpen(false)}>
          <div style={{ padding: "1.5rem", maxWidth: "450px" }}>
            <h3 style={{ margin: "0 0 0.5rem 0", color: "#0f172a" }}>Record Supplier Disbursement</h3>
            <p style={{ margin: "0 0 1rem 0", fontSize: "0.85rem", color: "#64748b" }}>
              Supplier: <strong>{selectedLedger?.supplier?.supplier_name}</strong>
            </p>

            <div style={{ marginBottom: "1rem" }}>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Payment Amount (₹) <span className="required-star">*</span>:
              </label>
              <Input
                type="number"
                step="0.01"
                min={0}
                value={payAmount}
                placeholder=""
                onChange={(e) => setPayAmount(e.target.value)}
              />
            </div>

            {(parseFloat(payAmount) || 0) > (selectedLedger?.outstanding || 0) && (
              <div style={{ margin: "-0.5rem 0 1rem", fontSize: "0.78rem", color: "#92400e", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: "6px", padding: "0.4rem 0.6rem" }}>
                This is more than the outstanding balance ({inr(selectedLedger?.outstanding)}). The extra will be kept as an advance credit with this supplier.
              </div>
            )}

            <div style={{ marginBottom: "1rem" }}>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Payment Date:
              </label>
              <Input type="date" value={payDate} max={new Date().toLocaleDateString("en-CA")} onChange={(e) => setPayDate(e.target.value)} />
            </div>

            <div style={{ marginBottom: "1rem" }}>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Payment Mode:
              </label>
              <select
                className="ui-input"
                style={{ width: "100%", padding: "0.45rem", borderRadius: "6px", border: "1px solid #cbd5e1" }}
                value={payMode}
                onChange={(e) => setPayMode(e.target.value)}
              >
                <option value="">Select payment mode</option>
                <option value="bank_transfer">Bank Transfer / NEFT / RTGS</option>
                <option value="cheque">Bank Cheque</option>
                <option value="upi">UPI</option>
                <option value="cash">Cash</option>
              </select>
            </div>

            <div style={{ marginBottom: "1rem" }}>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Transaction / UTR / Cheque Ref:
              </label>
              <Input
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder="e.g. UTR-8829103"
              />
            </div>

            <div style={{ marginBottom: "1.25rem" }}>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Remarks (optional):
              </label>
              <Input value={payRemarks} onChange={(e) => setPayRemarks(e.target.value)} placeholder="e.g. Against invoice INV-1042" />
            </div>

            <div className="hosp-revenue-pop-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", justifyContent: "flex-end" }}>
              <Button type="button" variant="secondary" onClick={() => setPaymentModalOpen(false)} disabled={savingPayment}>
                Cancel
              </Button>
              <Button
                type="button"
                className="primary"
                style={{ background: "#1B3B5A", borderColor: "#1B3B5A" }}
                onClick={() => void handleRecordPayment()}
                disabled={savingPayment}
              >
                {savingPayment ? "Saving..." : "Confirm Payment"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
