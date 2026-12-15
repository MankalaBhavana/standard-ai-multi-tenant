import type { RefObject } from "react";
import { brandHeaderRowHtml } from "../lib/printViaIframe";
import type { BrandingConfig } from "../lib/branding";

export type PrescriptionSheetMedicine = { id?: string; medicine_name: string; dosage?: string; frequency?: string; duration?: string; instructions?: string };
export type PrescriptionSheetOpts = {
  patientName: string;
  dateTimeText: string;
  patientUhid: string;
  tokenText: string;
  ageGenderText: string;
  doctorName: string;
  department: string;
  diagnosis: string;
  vitals?: { bp?: string; pulse?: string; temp?: string; weight?: string; height?: string; spo2?: string };
  chiefComplaint?: string;
  labs?: { fbs?: string; ppbs?: string; hba1c?: string; tchol?: string; ldl?: string; tgl?: string; vitd?: string };
  medicines: PrescriptionSheetMedicine[];
  labTests?: string;
  advice?: string;
  followUpDate?: string;
  extraClass?: string;
  sheetRef?: RefObject<HTMLDivElement | null>;
};

/** The HospAI A4 prescription sheet. One component so the doctor's page, the Patient Journey and the Patient Portal all render the identical layout. */
export default function PrescriptionSheet({ brand, ...opts }: PrescriptionSheetOpts & { brand: BrandingConfig | null }) {
  const validMeds = (opts.medicines || []).filter((m) => (m.medicine_name || "").trim());
  const v = opts.vitals || {};
  const l = opts.labs || {};
  return (
    <div className={`doctor-rx-sheet ${opts.extraClass || ""}`} ref={opts.sheetRef}>
      {/* Sheet Header: the same letterhead row used by every other printout/PDF (logo, title, alignment, offsets). */}
      <div
        className="rx-sheet-header rx-sheet-header--shared"
        style={{ display: "block" }}
        data-brand-version={brand?.hospital_title || ""}
        dangerouslySetInnerHTML={{ __html: brandHeaderRowHtml() }}
      />

      <div className="rx-sheet-divider"></div>

      {/* Patient & Doctor Meta Grid */}
      <div className="rx-sheet-meta-grid">
        <div className="meta-item">
          <span className="meta-lbl">Patient Name</span>
          <span className="meta-sep">:</span>
          <span className="meta-val" style={{ fontWeight: 800, color: "#102a43" }}>
            {opts.patientName || "—"}
          </span>
        </div>
        <div className="meta-item">
          <span className="meta-lbl">Date & Time</span>
          <span className="meta-sep">:</span>
          <span className="meta-val">{opts.dateTimeText}</span>
        </div>
        <div className="meta-item">
          <span className="meta-lbl">UHID</span>
          <span className="meta-sep">:</span>
          <span className="meta-val" style={{ fontWeight: 700 }}>
            {opts.patientUhid || "—"}
          </span>
        </div>
        <div className="meta-item">
          <span className="meta-lbl">Token / Queue</span>
          <span className="meta-sep">:</span>
          <span className="meta-val">{opts.tokenText}</span>
        </div>
        <div className="meta-item">
          <span className="meta-lbl">Age / Gender</span>
          <span className="meta-sep">:</span>
          <span className="meta-val">{opts.ageGenderText}</span>
        </div>
        <div className="meta-item">
          <span className="meta-lbl">Doctor</span>
          <span className="meta-sep">:</span>
          <span className="meta-val" style={{ fontWeight: 700, color: "#0369a1" }}>
            {opts.doctorName || "—"}
          </span>
        </div>
        <div className="meta-item">
          <span className="meta-lbl">Department</span>
          <span className="meta-sep">:</span>
          <span className="meta-val">{opts.department || "—"}</span>
        </div>
        <div className="meta-item">
          <span className="meta-lbl">Diagnosis</span>
          <span className="meta-sep">:</span>
          <span className="meta-val" style={{ fontWeight: 700 }}>
            {opts.diagnosis || "Under Evaluation"}
          </span>
        </div>
      </div>

      <div style={{ height: "1px", background: "#e2e8f0", margin: "6px 0 10px" }}></div>

      {/* Vitals summary if recorded */}
      {(v.bp || v.pulse || v.temp || v.weight || v.height || v.spo2 || opts.chiefComplaint) ? (
        <div
          style={{
            fontSize: "11px",
            color: "#475569",
            background: "#f8fafc",
            padding: "4px 8px",
            borderRadius: "4px",
            display: "flex",
            flexWrap: "wrap",
            gap: "6px 16px",
            marginBottom: "8px",
          }}
        >
          {opts.chiefComplaint && <span style={{ flexBasis: "100%" }}><strong>Chief Complaint:</strong> {opts.chiefComplaint}</span>}
          {v.bp && <span><strong>BP:</strong> {v.bp}</span>}
          {v.pulse && <span><strong>Pulse:</strong> {v.pulse}</span>}
          {v.temp && <span><strong>Temp:</strong> {v.temp}</span>}
          {v.weight && <span><strong>Wt:</strong> {v.weight}</span>}
          {v.height && <span><strong>Ht:</strong> {v.height}</span>}
          {v.spo2 && <span><strong>SpO2:</strong> {v.spo2}</span>}
        </div>
      ) : null}

      {/* Recent Lab Parameters if recorded */}
      {(l.fbs || l.ppbs || l.hba1c || l.tchol || l.ldl || l.tgl || l.vitd) ? (
        <div
          className="rx-sheet-labs-box"
          style={{
            fontSize: "11px",
            color: "#0f172a",
            background: "#f8fafc",
            border: "1px solid #cbd5e1",
            padding: "5px 10px",
            borderRadius: "4px",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "12px",
            marginBottom: "8px",
          }}
        >
          <span style={{ fontWeight: 700, color: "#0369a1", display: "inline-flex", alignItems: "center", gap: "4px" }}>
            <span>🔬</span> Recent Lab Parameters:
          </span>
          {l.fbs && <span><strong>FBS:</strong> {l.fbs} <span style={{ fontSize: "10px", color: "#64748b" }}>mg/dL</span></span>}
          {l.ppbs && <span><strong>PPBS:</strong> {l.ppbs} <span style={{ fontSize: "10px", color: "#64748b" }}>mg/dL</span></span>}
          {l.hba1c && <span><strong>HbA1c:</strong> {l.hba1c}<span style={{ fontSize: "10px", color: "#64748b" }}>%</span></span>}
          {l.tchol && <span><strong>T. Chol:</strong> {l.tchol} <span style={{ fontSize: "10px", color: "#64748b" }}>mg/dL</span></span>}
          {l.ldl && <span><strong>LDL:</strong> {l.ldl} <span style={{ fontSize: "10px", color: "#64748b" }}>mg/dL</span></span>}
          {l.tgl && <span><strong>TGL:</strong> {l.tgl} <span style={{ fontSize: "10px", color: "#64748b" }}>mg/dL</span></span>}
          {l.vitd && <span><strong>Vit-D:</strong> {l.vitd} <span style={{ fontSize: "10px", color: "#64748b" }}>ng/mL</span></span>}
        </div>
      ) : null}

      {/* Rx Symbol */}
      <div className="rx-sheet-symbol">℞</div>

      {/* Medicines Box */}
      <div className="rx-sheet-meds-box">
        <table className="rx-sheet-table">
          <thead>
            <tr>
              <th style={{ width: "30px", textAlign: "center" }}>#</th>
              <th style={{ textAlign: "left" }}>Medicine / Formulation</th>
              <th style={{ width: "85px" }}>Dosage</th>
              <th style={{ width: "110px" }}>Frequency</th>
              <th style={{ width: "80px" }}>Duration</th>
              <th style={{ textAlign: "left" }}>Instructions</th>
            </tr>
          </thead>
          <tbody>
            {validMeds.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: "center", padding: "16px", color: "#94a3b8" }}>
                  No medicines added yet.
                </td>
              </tr>
            ) : (
              validMeds.map((med, idx) => (
                <tr key={med.id || `med-row-${idx}`}>
                  <td style={{ textAlign: "center", fontWeight: 700 }}>{idx + 1}</td>
                  <td style={{ fontWeight: 700 }}>{med.medicine_name}</td>
                  <td>{med.dosage || ""}</td>
                  <td>{med.frequency || ""}</td>
                  <td>{med.duration || ""}</td>
                  <td style={{ fontStyle: "italic", color: "#475569" }}>{med.instructions || ""}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Lab Investigations */}
      {opts.labTests && (
        <div style={{ margin: "8px 0", fontSize: "11.5px" }}>
          <strong style={{ color: "#102a43" }}>Investigations Advised:</strong>{" "}
          <span style={{ color: "#334e68" }}>{opts.labTests}</span>
        </div>
      )}

      {/* Clinical Advice */}
      {opts.advice && opts.advice.trim() ? (
        <div className="rx-sheet-advice">
          <div className="advice-title">Doctor's Advice & Guidelines:</div>
          <ul className="advice-list">
            {opts.advice.split("\n").filter(Boolean).map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Follow-up date */}
      {opts.followUpDate && (
        <div style={{ marginTop: "10px", fontSize: "11.5px", fontWeight: 700, color: "#0369a1" }}>
          Review / Follow-up Visit on: {opts.followUpDate} (or earlier SOS)
        </div>
      )}

      {/* Doctor Details Block */}
      <div className="rx-sheet-signature-block">
        <div className="sig-name">{opts.doctorName}</div>
        <div className="sig-dept">{opts.department}</div>
        <div className="sig-reg">{brand?.hospital_title || "HospAI"} HMS</div>
      </div>

      {/* Footer */}
      <div className="rx-sheet-footer">
        This is a computer generated electronic prescription. Valid across {brand?.hospital_title || "HospAI"} Pharmacy and Diagnostic Labs.
      </div>
    </div>
  );
}
