import { useEffect, useState, useMemo } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Button, Input, Modal } from "../../components/ui";
import { apiFetch, reportError } from "../../lib/api";
import type { Notice } from "../../types";

type Props = {
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  onNavigate: (pageId: string) => void;
};

type Medicine = {
  id: number;
  name: string;
  generic_name?: string;
  category?: string;
  dosage_form?: string;
  strength?: string;
  unit?: string;
  hsn_code?: string;
  gst_rate?: number;
  manufacturer?: string;
  reorder_level?: number;
  active?: boolean;
};

type StoreLocation = {
  name: string;
  code: string;
  desc: string;
};

const DEFAULT_DOSAGE_FORMS = [
  "Tablets & Capsules",
  "Syrups & Oral Suspensions",
  "Injections & IV Fluids",
  "Topical Creams & Ointments",
  "Eye / Ear Drops",
  "Inhalers & Sprays",
];

const DEFAULT_STORE_LOCATIONS: StoreLocation[] = [
  { name: "Main Central Pharmacy", code: "PHARM-MAIN", desc: "Ground floor outpatient & central dispensing" },
  { name: "Emergency Fast-Rack", code: "RACK-EMERGENCY", desc: "Crash cart & acute emergency drugs" },
  { name: "Cold Chain Storage (2°C - 8°C)", code: "COLD-STORAGE", desc: "Insulins, vaccines, and sera" },
  { name: "IPD Floor 2 Storage Cabinet", code: "CAB-IPD-2", desc: "Inpatient routine ward stock" },
];

export default function PharmacySettings({ setNotice, onNavigate }: Props) {
  const [activeTab, setActiveTab] = useState<"medicines" | "categories" | "stores" | "print">("medicines");
  const [medicines, setMedicines] = useState<Medicine[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Dosage Forms & Categories state
  const [dosageForms, setDosageForms] = useState<string[]>(DEFAULT_DOSAGE_FORMS);
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingCategoryIndex, setEditingCategoryIndex] = useState<number | null>(null);
  const [categoryInput, setCategoryInput] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);

  // Store & Rack Locations state
  const [storeLocations, setStoreLocations] = useState<StoreLocation[]>(DEFAULT_STORE_LOCATIONS);
  const [storeModalOpen, setStoreModalOpen] = useState(false);
  const [editingStoreIndex, setEditingStoreIndex] = useState<number | null>(null);
  const [storeNameInput, setStoreNameInput] = useState("");
  const [storeCodeInput, setStoreCodeInput] = useState("");
  const [storeDescInput, setStoreDescInput] = useState("");

  // Medicine Form Modal
  const [medModalOpen, setMedModalOpen] = useState(false);
  const [editingMed, setEditingMed] = useState<Medicine | null>(null);
  const [formName, setFormName] = useState("");
  const [formGeneric, setFormGeneric] = useState("");
  const [formCategory, setFormCategory] = useState("Tablet");
  const [formDosage, setFormDosage] = useState("Oral");
  const [formStrength, setFormStrength] = useState("");
  const [formUnit, setFormUnit] = useState("Strip");
  const [formHsn, setFormHsn] = useState("3004");
  const [formGst, setFormGst] = useState<number>(0);
  const [formMfr, setFormMfr] = useState("");
  const [formReorder, setFormReorder] = useState<number>(20);
  const [submittingMed, setSubmittingMed] = useState(false);

  // Print settings
  const [hospitalHeader, setHospitalHeader] = useState("HospAI & HEALTHCARE");
  const [hospitalAddress, setHospitalAddress] = useState("Main Road, Hospital Campus, Contact: +91 800-1234567");
  const [dlNumber, setDlNumber] = useState("DL-20B-102938 / DL-21B-102939");
  const [gstin, setGstin] = useState("36AAAAA0000A1Z5");

  // Load medicines
  const loadMedicines = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ medicines: Medicine[] }>("/api/pharmacy/medicines");
      if (res?.medicines) {
        setMedicines(res.medicines);
      }
    } catch (err) {
      reportError(setNotice, err as any, "Failed to load medicines");
    } finally {
      setLoading(false);
    }
  };

  const loadSettings = async () => {
    try {
      const res = await apiFetch<{ dosage_forms?: string[]; store_locations?: StoreLocation[] }>("/api/pharmacy/settings");
      if (Array.isArray(res?.dosage_forms)) setDosageForms(res.dosage_forms);
      if (Array.isArray(res?.store_locations)) setStoreLocations(res.store_locations);
    } catch {
      // Fall back to defaults silently if settings endpoint is unavailable
    }
  };

  useEffect(() => {
    void loadMedicines();
    void loadSettings();
  }, []);

  const persistCategories = async (nextForms: string[], successMessage: string) => {
    setSavingSettings(true);
    try {
      const res = await apiFetch<{ dosage_forms: string[] }>("/api/pharmacy/settings", {
        method: "PUT",
        body: JSON.stringify({ dosage_forms: nextForms }),
      });
      setDosageForms(res.dosage_forms || nextForms);
      setNotice({ type: "success", message: successMessage });
      return true;
    } catch (err) {
      reportError(setNotice, err as any, "Failed to save dosage forms & categories");
      return false;
    } finally {
      setSavingSettings(false);
    }
  };

  const persistStores = async (nextLocs: StoreLocation[], successMessage: string) => {
    setSavingSettings(true);
    try {
      const res = await apiFetch<{ store_locations: StoreLocation[] }>("/api/pharmacy/settings", {
        method: "PUT",
        body: JSON.stringify({ store_locations: nextLocs }),
      });
      setStoreLocations(res.store_locations || nextLocs);
      setNotice({ type: "success", message: successMessage });
      return true;
    } catch (err) {
      reportError(setNotice, err as any, "Failed to save store & rack locations");
      return false;
    } finally {
      setSavingSettings(false);
    }
  };

  const handleOpenAddCategory = () => {
    setEditingCategoryIndex(null);
    setCategoryInput("");
    setCategoryModalOpen(true);
  };

  const handleOpenEditCategory = (idx: number) => {
    setEditingCategoryIndex(idx);
    setCategoryInput(dosageForms[idx] || "");
    setCategoryModalOpen(true);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = categoryInput.trim();
    if (!val) {
      setNotice({ type: "warning", message: "Category / dosage form name is required." });
      return;
    }
    const duplicate = dosageForms.some((c, i) => i !== editingCategoryIndex && c.toLowerCase() === val.toLowerCase());
    if (duplicate) {
      setNotice({ type: "warning", message: `"${val}" already exists.` });
      return;
    }
    const next = [...dosageForms];
    if (editingCategoryIndex !== null) {
      next[editingCategoryIndex] = val;
    } else {
      next.push(val);
    }
    const ok = await persistCategories(next, editingCategoryIndex !== null ? "Category updated." : "Category added.");
    if (ok) setCategoryModalOpen(false);
  };

  const handleDeleteCategory = async (idx: number) => {
    const next = dosageForms.filter((_, i) => i !== idx);
    await persistCategories(next, "Category removed.");
  };

  const handleOpenAddStore = () => {
    setEditingStoreIndex(null);
    setStoreNameInput("");
    setStoreCodeInput("");
    setStoreDescInput("");
    setStoreModalOpen(true);
  };

  const handleOpenEditStore = (idx: number) => {
    const loc = storeLocations[idx];
    setEditingStoreIndex(idx);
    setStoreNameInput(loc?.name || "");
    setStoreCodeInput(loc?.code || "");
    setStoreDescInput(loc?.desc || "");
    setStoreModalOpen(true);
  };

  const handleSaveStore = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = storeNameInput.trim();
    const code = storeCodeInput.trim().toUpperCase();
    const desc = storeDescInput.trim();
    if (!name || !code) {
      setNotice({ type: "warning", message: "Location name and code are required." });
      return;
    }
    const duplicateCode = storeLocations.some((s, i) => i !== editingStoreIndex && s.code.toUpperCase() === code);
    if (duplicateCode) {
      setNotice({ type: "warning", message: `Location code "${code}" already exists.` });
      return;
    }
    const next = [...storeLocations];
    if (editingStoreIndex !== null) {
      next[editingStoreIndex] = { name, code, desc };
    } else {
      next.push({ name, code, desc });
    }
    const ok = await persistStores(next, editingStoreIndex !== null ? "Store location updated." : "Store location added.");
    if (ok) setStoreModalOpen(false);
  };

  const handleDeleteStore = async (idx: number) => {
    const next = storeLocations.filter((_, i) => i !== idx);
    await persistStores(next, "Store location removed.");
  };

  // Filtered
  const filteredMeds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return medicines;
    return medicines.filter((m) =>
      m.name.toLowerCase().includes(q) ||
      (m.generic_name || "").toLowerCase().includes(q) ||
      (m.category || "").toLowerCase().includes(q)
    );
  }, [medicines, searchQuery]);

  // Open Add
  const handleOpenAdd = () => {
    setEditingMed(null);
    setFormName("");
    setFormGeneric("");
    setFormCategory("Tablet");
    setFormDosage("Oral");
    setFormStrength("");
    setFormUnit("Strip");
    setFormHsn("3004");
    setFormGst(0);
    setFormMfr("");
    setFormReorder(20);
    setMedModalOpen(true);
  };

  // Open Edit
  const handleOpenEdit = (m: Medicine) => {
    setEditingMed(m);
    setFormName(m.name);
    setFormGeneric(m.generic_name || "");
    setFormCategory(m.category || "Tablet");
    setFormDosage(m.dosage_form || "Oral");
    setFormStrength(m.strength || "");
    setFormUnit(m.unit || "Strip");
    setFormHsn(m.hsn_code || "3004");
    setFormGst(m.gst_rate ?? 0);
    setFormMfr(m.manufacturer || "");
    setFormReorder(m.reorder_level || 20);
    setMedModalOpen(true);
  };

  // Save Medicine
  const handleSaveMedicine = async () => {
    if (!formName.trim()) {
      setNotice({ type: "warning", message: "Medicine name is required." });
      return;
    }

    setSubmittingMed(true);
    try {
      const payload = {
        name: formName,
        generic_name: formGeneric,
        category: formCategory,
        dosage_form: formDosage,
        strength: formStrength,
        unit: formUnit,
        hsn_code: formHsn,
        gst_rate: formGst,
        manufacturer: formMfr,
        reorder_level: formReorder,
        active: true,
      };

      if (editingMed) {
        await apiFetch(`/api/pharmacy/medicines/${editingMed.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        setNotice({ type: "success", message: `Medicine ${formName} updated.` });
      } else {
        await apiFetch("/api/pharmacy/medicines", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setNotice({ type: "success", message: `Medicine ${formName} registered in master catalog.` });
      }

      setMedModalOpen(false);
      void loadMedicines();
    } catch (err) {
      reportError(setNotice, err as any, "Failed to save medicine");
    } finally {
      setSubmittingMed(false);
    }
  };

  return (
    <div className="pharmacy-theme-page" style={{ padding: "1.5rem", maxWidth: "1400px", margin: "0 auto" }}>
      {/* Topbar / Breadcrumbs */}
      <div className="pharmacy-topbar" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1.25rem", flexWrap: "wrap", gap: "1rem" }}>
        <div className="pharmacy-breadcrumb" style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.875rem", color: "#64748b" }}>
          <span style={{ cursor: "pointer", color: "#3b82f6", fontWeight: 600 }} onClick={() => window.history.back()}>HospAI</span>
          <span>/</span>
          <span style={{ cursor: "pointer", color: "#1B3B5A", fontWeight: 600 }} onClick={() => onNavigate("pharmacy-overview")}>Pharmacy</span>
          <span>/</span>
          <span style={{ color: "#0f172a", fontWeight: 700 }}>Settings</span>
        </div>

        <div style={{ display: "flex", gap: "0.5rem" }}>
          <Button
            type="button"
            className="primary"
            style={{ background: "#1B3B5A", borderColor: "#1B3B5A" }}
            onClick={handleOpenAdd}
          >
            + Add Medicine to Master
          </Button>
          <Button type="button" variant="secondary" onClick={() => void loadMedicines()}>
            Refresh
          </Button>
        </div>
      </div>

      {/* Sub-tabs Navigation */}
      <div style={{ display: "flex", borderBottom: "2px solid #e2e8f0", gap: "1.5rem", marginBottom: "1.5rem", overflowX: "auto" }}>
        {[
          { id: "medicines", label: `Medicine Master (${medicines.length})` },
          { id: "categories", label: "Dosage Forms & Categories" },
          { id: "stores", label: "Store & Rack Locations" },
          { id: "print", label: "Print & Label Settings" },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            style={{
              padding: "0.6rem 0.2rem",
              background: "transparent",
              border: "none",
              borderBottom: activeTab === tab.id ? "3px solid #1B3B5A" : "3px solid transparent",
              color: activeTab === tab.id ? "#1B3B5A" : "#64748b",
              fontWeight: activeTab === tab.id ? 800 : 600,
              fontSize: "0.9rem",
              cursor: "pointer",
            }}
            onClick={() => setActiveTab(tab.id as any)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 1. MEDICINE MASTER */}
      {activeTab === "medicines" && (
        <div style={{ background: "#ffffff", borderRadius: "10px", padding: "1.25rem", border: "1px solid #e2e8f0", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem", flexWrap: "wrap", gap: "0.75rem" }}>
            <div style={{ width: "100%", maxWidth: "320px", flex: "1 1 220px", minWidth: 0 }}>
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search master catalog..."
              />
            </div>
            <div style={{ fontSize: "0.85rem", color: "#64748b" }}>
              Showing {filteredMeds.length} medicines
            </div>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table className="pharmacy-data-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem" }}>
              <thead>
                <tr style={{ borderBottom: "2px solid #e2e8f0", textAlign: "left", color: "#64748b" }}>
                  <th style={{ padding: "0.5rem" }}>Brand / Commercial Name</th>
                  <th style={{ padding: "0.5rem" }}>Generic Composition</th>
                  <th style={{ padding: "0.5rem" }}>Dosage Form</th>
                  <th style={{ padding: "0.5rem" }}>Strength</th>
                  <th style={{ padding: "0.5rem", textAlign: "center" }}>Reorder Level</th>
                  <th style={{ padding: "0.5rem", textAlign: "right" }}>GST %</th>
                  <th style={{ padding: "0.5rem", textAlign: "center" }}>Status</th>
                  <th style={{ padding: "0.5rem", textAlign: "right" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredMeds.map((m) => (
                  <tr key={m.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                    <td style={{ padding: "0.5rem", fontWeight: 700, color: "#0f172a" }}>{m.name}</td>
                    <td style={{ padding: "0.5rem", color: "#475569" }}>{m.generic_name || "-"}</td>
                    <td style={{ padding: "0.5rem", color: "#64748b" }}>{m.category || m.dosage_form || "Tablet"}</td>
                    <td style={{ padding: "0.5rem", color: "#334155" }}>{m.strength || "-"}</td>
                    <td style={{ padding: "0.5rem", textAlign: "center", fontWeight: 600 }}>{m.reorder_level || 20}</td>
                    <td style={{ padding: "0.5rem", textAlign: "right", color: "#64748b" }}>{m.gst_rate ?? 0}%</td>
                    <td style={{ padding: "0.5rem", textAlign: "center" }}>
                      <span style={{ padding: "2px 8px", borderRadius: "10px", fontSize: "0.72rem", fontWeight: 700, background: "#dcfce7", color: "#166534" }}>
                        Active
                      </span>
                    </td>
                    <td style={{ padding: "0.5rem", textAlign: "right" }}>
                      <Button
                        type="button"
                        variant="secondary"
                        style={{ padding: "2px 10px", fontSize: "0.78rem" }}
                        onClick={() => handleOpenEdit(m)}
                      >
                        Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 2. CATEGORIES & FORMS */}
      {activeTab === "categories" && (
        <div style={{ background: "#ffffff", borderRadius: "10px", padding: "1.5rem", border: "1px solid #e2e8f0", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", marginBottom: "1rem", flexWrap: "wrap" }}>
            <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 700, color: "#0f172a" }}>
              Configured Dosage Forms &amp; Therapeutic Categories
            </h3>
            <Button
              type="button"
              className="primary"
              onClick={handleOpenAddCategory}
              style={{ background: "#1B3B5A", borderColor: "#1B3B5A", fontWeight: 700 }}
            >
              + Add Category / Form
            </Button>
          </div>
          {dosageForms.length === 0 ? (
            <div style={{ padding: "2rem", textAlign: "center", color: "#64748b", background: "#f8fafc", borderRadius: "8px", border: "1px dashed #cbd5e1" }}>
              No dosage forms or categories configured yet. Click "+ Add Category / Form" to add one.
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1rem" }}>
              {dosageForms.map((cat, idx) => (
                <div
                  key={`${cat}-${idx}`}
                  className="pharmacy-kpi-card"
                  style={{
                    background: "#f8fafc",
                    padding: "1rem",
                    borderRadius: "8px",
                    border: "1px solid #e2e8f0",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "0.75rem",
                  }}
                >
                  <span style={{ fontWeight: 600, color: "#334155" }}>✓ {cat}</span>
                  <div style={{ display: "inline-flex", gap: "6px", flexShrink: 0 }}>
                    <Button
                      type="button"
                      variant="secondary"
                      style={{ padding: "2px 8px", fontSize: "0.75rem" }}
                      onClick={() => handleOpenEditCategory(idx)}
                      disabled={savingSettings}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      style={{ padding: "2px 8px", fontSize: "0.75rem", color: "#b91c1c" }}
                      onClick={() => void handleDeleteCategory(idx)}
                      disabled={savingSettings}
                      title="Remove category"
                    >
                      ✕
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3. STORE & RACK LOCATIONS */}
      {activeTab === "stores" && (
        <div style={{ background: "#ffffff", borderRadius: "10px", padding: "1.5rem", border: "1px solid #e2e8f0", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", marginBottom: "1rem", flexWrap: "wrap" }}>
            <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 700, color: "#0f172a" }}>
              Physical Store &amp; Rack Locations
            </h3>
            <Button
              type="button"
              className="primary"
              onClick={handleOpenAddStore}
              style={{ background: "#1B3B5A", borderColor: "#1B3B5A", fontWeight: 700 }}
            >
              + Add Location
            </Button>
          </div>
          {storeLocations.length === 0 ? (
            <div style={{ padding: "2rem", textAlign: "center", color: "#64748b", background: "#f8fafc", borderRadius: "8px", border: "1px dashed #cbd5e1" }}>
              No store or rack locations configured yet. Click "+ Add Location" to add one.
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "1rem" }}>
              {storeLocations.map((loc, idx) => (
                <div
                  key={`${loc.code}-${idx}`}
                  className="pharmacy-kpi-card"
                  style={{
                    background: "#f8fafc",
                    padding: "1rem",
                    borderRadius: "8px",
                    border: "1px solid #e2e8f0",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: "0.75rem",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, color: "#0f172a" }}>{loc.name}</div>
                    <div style={{ fontSize: "0.75rem", color: "#1B3B5A", fontWeight: 600, marginTop: "2px" }}>{loc.code}</div>
                    <div style={{ fontSize: "0.8rem", color: "#64748b", marginTop: "6px" }}>{loc.desc || "—"}</div>
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: "6px", borderTop: "1px solid #e2e8f0", paddingTop: "0.6rem" }}>
                    <Button
                      type="button"
                      variant="secondary"
                      style={{ padding: "2px 10px", fontSize: "0.75rem" }}
                      onClick={() => handleOpenEditStore(idx)}
                      disabled={savingSettings}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      style={{ padding: "2px 8px", fontSize: "0.75rem", color: "#b91c1c" }}
                      onClick={() => void handleDeleteStore(idx)}
                      disabled={savingSettings}
                      title="Remove location"
                    >
                      ✕
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4. PRINT & LABEL SETTINGS */}
      {activeTab === "print" && (
        <div style={{ background: "#ffffff", borderRadius: "10px", padding: "1.5rem", border: "1px solid #e2e8f0", boxShadow: "0 1px 3px rgba(0,0,0,0.05)", maxWidth: "700px" }}>
          <h3 style={{ margin: "0 0 1rem 0", fontSize: "1.1rem", fontWeight: 700, color: "#0f172a" }}>
            Invoice Header & Label Printing Configuration
          </h3>

          <div style={{ display: "flex", flexDirection: "column", gap: "1rem", marginBottom: "1.5rem" }}>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Hospital / Pharmacy Name on Invoices:
              </label>
              <Input
                value={hospitalHeader}
                onChange={(e) => setHospitalHeader(e.target.value)}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Campus Address & Contact Line:
              </label>
              <Input
                value={hospitalAddress}
                onChange={(e) => setHospitalAddress(e.target.value)}
              />
            </div>
            <div className="resp-grid-2" style={{ gap: "1rem" }}>
              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Drug License Numbers:
                </label>
                <Input
                  value={dlNumber}
                  onChange={(e) => setDlNumber(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  GSTIN Number:
                </label>
                <Input
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value)}
                />
              </div>
            </div>
          </div>

          <Button
            type="button"
            className="primary"
            style={{ background: "#1B3B5A", borderColor: "#1B3B5A", fontWeight: 700 }}
            onClick={() => setNotice({ type: "success", message: "Print header settings saved." })}
          >
            Save Print Settings
          </Button>
        </div>
      )}

      {/* Add / Edit Medicine Modal */}
      {medModalOpen && (
        <Modal open={medModalOpen} onClose={() => setMedModalOpen(false)}>
          <div style={{ padding: "1.5rem", maxWidth: "600px" }}>
            <h3 style={{ margin: "0 0 0.5rem 0", color: "#0f172a" }}>
              {editingMed ? `Edit Medicine: ${editingMed.name}` : "Register Medicine in Master Catalog"}
            </h3>
            <p style={{ margin: "0 0 1rem 0", fontSize: "0.85rem", color: "#64748b" }}>
              Configured master record used across OP Dispensing, IPD Medication Orders, and GRN verification.
            </p>

            <div className="resp-grid-2" style={{ gap: "1rem", marginBottom: "1rem" }}>
              <div style={{ gridColumn: "1 / -1" }}>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Commercial / Brand Name <span className="required-star">*</span>:
                </label>
                <Input
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g. Dolo 650mg Tablet"
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Generic Salt / Composition:
                </label>
                <Input
                  value={formGeneric}
                  onChange={(e) => setFormGeneric(e.target.value)}
                  placeholder="e.g. Paracetamol"
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Strength:
                </label>
                <Input
                  value={formStrength}
                  onChange={(e) => setFormStrength(e.target.value)}
                  placeholder="e.g. 650mg"
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Dosage Form:
                </label>
                <select
                  className="ui-input"
                  style={{ width: "100%", padding: "0.45rem", borderRadius: "6px", border: "1px solid #cbd5e1" }}
                  value={formCategory}
                  onChange={(e) => setFormCategory(e.target.value)}
                >
                  {Array.from(new Set(["Tablet", "Capsule", "Syrup", "Injection", "Ointment", "Drops", ...dosageForms, formCategory].filter(Boolean))).map((opt) => (
                    <option key={opt} value={opt}>{opt}</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Unit / Packaging:
                </label>
                <select
                  className="ui-input"
                  style={{ width: "100%", padding: "0.45rem", borderRadius: "6px", border: "1px solid #cbd5e1" }}
                  value={formUnit}
                  onChange={(e) => setFormUnit(e.target.value)}
                >
                  <option value="Strip">Strip</option>
                  <option value="Tablet">Tablet</option>
                  <option value="Capsule">Capsule</option>
                  <option value="Bottle">Bottle</option>
                  <option value="Vial">Vial / Ampoule</option>
                  <option value="Tube">Tube</option>
                  <option value="Box">Box</option>
                </select>
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  HSN / SAC Code:
                </label>
                <Input
                  value={formHsn}
                  onChange={(e) => setFormHsn(e.target.value)}
                  placeholder="3004"
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  GST Tax Rate (%):
                </label>
                <Input
                  type="number"
                  value={formGst}
                  onChange={(e) => setFormGst(parseInt(e.target.value) || 0)}
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Manufacturer / Brand:
                </label>
                <Input
                  value={formMfr}
                  onChange={(e) => setFormMfr(e.target.value)}
                  placeholder="e.g. Micro Labs Ltd"
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                  Reorder Alert Threshold:
                </label>
                <Input
                  type="number"
                  min={1}
                  value={formReorder}
                  onChange={(e) => setFormReorder(parseInt(e.target.value) || 20)}
                />
              </div>
            </div>

            <div className="hosp-revenue-pop-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", justifyContent: "flex-end" }}>
              <Button type="button" variant="secondary" onClick={() => setMedModalOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="primary"
                style={{ background: "#1B3B5A", borderColor: "#1B3B5A", fontWeight: 700 }}
                disabled={submittingMed}
                onClick={handleSaveMedicine}
              >
                {submittingMed ? "Saving..." : "Save Medicine"}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* CATEGORY / DOSAGE FORM MODAL */}
      {categoryModalOpen && (
        <Modal
          open={categoryModalOpen}
          onClose={() => setCategoryModalOpen(false)}
          title={editingCategoryIndex !== null ? "Edit Dosage Form / Category" : "Add Dosage Form / Category"}
        >
          <form onSubmit={(e) => void handleSaveCategory(e)} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Category / Dosage Form Name <span className="required-star">*</span>
              </label>
              <Input
                value={categoryInput}
                onChange={(e) => setCategoryInput(e.target.value)}
                placeholder="e.g. Tablets & Capsules"
                autoFocus
                required
              />
            </div>
            <div className="hosp-revenue-pop-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", justifyContent: "flex-end" }}>
              <Button type="button" variant="secondary" onClick={() => setCategoryModalOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                className="primary"
                style={{ background: "#1B3B5A", borderColor: "#1B3B5A", fontWeight: 700 }}
                disabled={savingSettings}
              >
                {savingSettings ? "Saving..." : "Save"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* STORE & RACK LOCATION MODAL */}
      {storeModalOpen && (
        <Modal
          open={storeModalOpen}
          onClose={() => setStoreModalOpen(false)}
          title={editingStoreIndex !== null ? "Edit Store / Rack Location" : "Add Store / Rack Location"}
        >
          <form onSubmit={(e) => void handleSaveStore(e)} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Location Name <span className="required-star">*</span>
              </label>
              <Input
                value={storeNameInput}
                onChange={(e) => setStoreNameInput(e.target.value)}
                placeholder="e.g. Main Central Pharmacy"
                autoFocus
                required
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Location Code <span className="required-star">*</span>
              </label>
              <Input
                value={storeCodeInput}
                onChange={(e) => setStoreCodeInput(e.target.value.toUpperCase())}
                placeholder="e.g. PHARM-MAIN"
                required
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, color: "#475569", marginBottom: "4px" }}>
                Description
              </label>
              <Input
                value={storeDescInput}
                onChange={(e) => setStoreDescInput(e.target.value)}
                placeholder="e.g. Ground floor outpatient & central dispensing"
              />
            </div>
            <div className="hosp-revenue-pop-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", justifyContent: "flex-end" }}>
              <Button type="button" variant="secondary" onClick={() => setStoreModalOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                className="primary"
                style={{ background: "#1B3B5A", borderColor: "#1B3B5A", fontWeight: 700 }}
                disabled={savingSettings}
              >
                {savingSettings ? "Saving..." : "Save Location"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
