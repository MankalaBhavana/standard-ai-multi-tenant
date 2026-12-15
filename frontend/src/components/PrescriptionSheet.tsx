import type { CSSProperties, RefObject } from "react";
import BrandLogo from "./BrandLogo";
import { fitMm } from "../lib/branding";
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
  vitals?: { bp?: string; pulse?: string; temp?: string; weight?: string; spo2?: string };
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
      {/* Sheet Header */}
      <div className="rx-sheet-header">
        {(() => {
          const titleText = (brand?.hospital_title || "").trim();
          const tLen = titleText.length;
          const rxFontSize = tLen > 45 ? "15px" : tLen > 32 ? "18px" : tLen > 22 ? "21px" : "24px";
          const hasLogo = !!brand?.logo?.data_uri;
          const align = brand?.logo_alignment || "left";
          const titleCol = (
            <div className="rx-sheet-title-col" style={{ flex: 1, minWidth: 0, textAlign: hasLogo && !titleText ? "left" : "center", alignItems: "center" }}>
              <div className="rx-sheet-brand-name" style={{ fontSize: rxFontSize, wordBreak: "break-word", whiteSpace: "pre-line" }}>
                {titleText ? titleText : <>Hosp<span className="brand-red">AI</span></>}
              </div>
              {!titleText && <div className="rx-sheet-brand-sub">MULTISPECIALITY HOSPITAL & RESEARCH CENTRE</div>}
            </div>
          );
          if (!hasLogo) {
            if (titleText) return <div className="rx-sheet-logo-group" style={{ width: "100%", justifyContent: "center" }}>{titleCol}</div>;
            return (
              <div className="rx-sheet-logo-group">
                <BrandLogo className="brand-logo-img" />
                {titleCol}
              </div>
            );
          }
          const [lw, lh] = fitMm(brand!.logo!.width_px, brand!.logo!.height_px, brand!.logo_box_mm[0], brand!.logo_box_mm[1], brand!.auto_fit_scaling);
          const safeOffsetY = Math.max(brand!.logo_offset_y_mm ?? 0, -2.5);
          const logoImg = (
            <img
              src={brand!.logo!.data_uri}
              alt={brand!.hospital_title || "Hospital logo"}
              style={{ display: "block", width: `${lw}mm`, height: `${lh}mm`, maxWidth: "100%", objectFit: "contain", position: "relative", left: `${brand!.logo_offset_x_mm ?? 0}mm`, top: `${safeOffsetY}mm` }}
            />
          );
          const slot = (justify: string, visible: boolean) => (
            <div style={{ flexShrink: 0, width: `${lw}mm`, display: "flex", alignItems: "center", justifyContent: justify, overflow: "visible", visibility: visible ? "visible" : "hidden" }}>
              {visible ? logoImg : null}
            </div>
          );
          const wrap: CSSProperties = { width: "100%", display: "flex", alignItems: "center", gap: "3mm", padding: "2.5mm 0", overflow: "visible" };
          if (!titleText) {
            const j = align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start";
            return <div style={{ ...wrap, justifyContent: j }}>{logoImg}</div>;
          }
          if (align === "center") {
            return <div style={{ ...wrap, flexDirection: "column", justifyContent: "center" }}>{logoImg}{titleCol}</div>;
          }
          if (align === "right") {
            return <div style={{ ...wrap, justifyContent: "space-between" }}>{slot("flex-start", false)}{titleCol}{slot("flex-end", true)}</div>;
          }
          return <div style={{ ...wrap, justifyContent: "space-between" }}>{slot("flex-start", true)}{titleCol}{slot("flex-end", false)}</div>;
        })()}
      </div>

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
      {(v.bp || v.pulse || v.temp || v.weight || v.spo2) ? (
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
          {v.bp && <span><strong>BP:</strong> {v.bp}</span>}
          {v.pulse && <span><strong>Pulse:</strong> {v.pulse}</span>}
          {v.temp && <span><strong>Temp:</strong> {v.temp}</span>}
          {v.weight && <span><strong>Wt:</strong> {v.weight}</span>}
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
        <div className="sig-reg">Reg. No: TSMC-48291 • {brand?.hospital_title || "HospAI"} HMS</div>
      </div>

      {/* Footer */}
      <div className="rx-sheet-footer">
        This is a computer generated electronic prescription. Valid across {brand?.hospital_title || "HospAI"} Pharmacy and Diagnostic Labs.
      </div>
    </div>
  );
}
