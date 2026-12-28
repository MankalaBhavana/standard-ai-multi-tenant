import type { IconType } from "react-icons";
import {
  MdBolt, MdChevronRight, MdOutlineAddCircle, MdOutlineAssessment, MdOutlineAssignmentInd, MdOutlineBarChart, MdOutlineBed,
  MdOutlineBiotech, MdOutlineDescription, MdOutlineEditNote, MdOutlineEmergency, MdOutlineEventRepeat, MdOutlineGroups,
  MdOutlineHistory, MdOutlineInventory2, MdOutlineMedication, MdOutlinePayments, MdOutlinePendingActions, MdOutlinePersonAdd,
  MdOutlinePersonSearch, MdOutlineReceiptLong, MdOutlineScience, MdOutlineTune, MdOutlineVaccines,
} from "react-icons/md";
import { Card, CardContent, CardHeader, CardTitle } from "./ui";

export type QuickAction = { label: string; page: string };

type Tone = "blue" | "teal" | "slate" | "green" | "amber";

// Look of each destination: icon, colour family and the line under its name.
const META: Record<string, [IconType, Tone, string]> = {
  add: [MdOutlinePersonAdd, "blue", "New OP & UHID intake"],
  patients: [MdOutlinePersonSearch, "blue", "Search patient directory"],
  "op-queue-management": [MdOutlinePendingActions, "teal", "Live tokens & triage"],
  "patient-journey": [MdOutlineAssignmentInd, "blue", "Unified clinical record"],
  "op-desk": [MdOutlineTune, "slate", "Clinics, tariffs & roles"],
  readmit: [MdOutlineEventRepeat, "blue", "Follow-up check-in"],
  "bed-management": [MdOutlineBed, "teal", "Ward & bed occupancy"],
  "pharmacy-overview": [MdOutlineMedication, "green", "Dispensing & stock"],
  "diag-orders-billing": [MdOutlineBiotech, "green", "Test orders & invoices"],
  "billing-module-collections": [MdOutlineBarChart, "amber", "Collections & MIS"],
  "doctor-prescription": [MdOutlineEditNote, "teal", "Consult & prescribe"],
  "doctors-history": [MdOutlineHistory, "slate", "Past consultations"],
  "inpatient-patients": [MdOutlineGroups, "teal", "Admitted patients"],
  "discharge-summary": [MdOutlineDescription, "blue", "Draft & approve"],
  "emergency-worklist": [MdOutlineEmergency, "amber", "Casualty cases"],
  "nurse-station": [MdOutlineVaccines, "teal", "Ward tasks & vitals"],
  "ip-admission": [MdOutlineAddCircle, "blue", "Admit a patient"],
  "pharmacy-op-dispense": [MdOutlineReceiptLong, "green", "Counter sales"],
  "pharmacy-ip-dispense": [MdOutlineMedication, "green", "Ward issues"],
  "pharmacy-inventory": [MdOutlineInventory2, "slate", "Stock & batches"],
  "pharmacy-purchases": [MdOutlineInventory2, "green", "Purchases & receipts"],
  "pharmacy-reports": [MdOutlineAssessment, "amber", "Sales & stock reports"],
  "diag-overview": [MdOutlineScience, "teal", "Today's workload"],
  "diag-laboratory": [MdOutlineScience, "green", "Samples & results"],
  "diag-imaging": [MdOutlineBiotech, "blue", "Scans & radiology"],
  "diag-reports-approval": [MdOutlineDescription, "teal", "Review & release"],
  "diag-reports-history": [MdOutlineHistory, "slate", "Released reports"],
  "diag-quality-equipment": [MdOutlineTune, "slate", "QC & equipment"],
  "billing-overview": [MdOutlinePayments, "teal", "Billing at a glance"],
  "billing-patient-bills": [MdOutlineReceiptLong, "blue", "Bills & receipts"],
  "billing-create-invoice": [MdOutlineAddCircle, "green", "Raise a new bill"],
  "billing-ip-discharge": [MdOutlineBed, "teal", "Settle a stay"],
  "billing-advances-refunds": [MdOutlinePayments, "green", "Deposits & returns"],
  "billing-invoices": [MdOutlineDescription, "slate", "Issued bills"],
  "billing-reports-day-close": [MdOutlineAssessment, "amber", "Cashier reconciliation"],
};

/** The dashboard's shortcut cards. */
export default function QuickActions({ actions, subtitle, onSelect }: { actions: QuickAction[]; subtitle?: string; onSelect: (page: string) => void }) {
  return (
    <Card className="panel hosp-section-card">
      <CardHeader style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
        <CardTitle>
          <span className="hqa-title"><span className="hqa-bolt" aria-hidden="true"><MdBolt /></span>Quick Actions</span>
        </CardTitle>
        {subtitle && <span className="hosp-quick-subtitle">{subtitle}</span>}
      </CardHeader>
      <CardContent>
        <div className="hqa-grid">
          {actions.map(({ label, page }) => {
            const [Icon, tone, description] = META[page] || [MdOutlineDescription, "slate", ""];
            return (
              <button key={page} type="button" className={`hqa-card hqa-card--${tone}`} onClick={() => onSelect(page)}>
                <span className="hqa-top" aria-hidden="true">
                  <span className="hqa-icon"><Icon /></span>
                  <MdChevronRight className="hqa-chevron" />
                </span>
                <span>
                  <span className="hqa-label">{label}</span>
                  <span className="hqa-desc">{description}</span>
                </span>
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
