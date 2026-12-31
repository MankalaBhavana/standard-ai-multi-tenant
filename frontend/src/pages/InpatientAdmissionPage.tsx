import { useState, useEffect, useMemo } from "react";
import { MdNotificationsActive } from "react-icons/md";
import { brandTitle, escapeBrandText, getBranding } from "../lib/branding";
import type { Dispatch, SetStateAction } from "react";
import type { Notice } from "../types";
import { apiFetch, reportError } from "../lib/api";
import { printViaIframe } from "../lib/printViaIframe";
import { formatPhone, splitStoredPhone, toWhatsAppNumber } from "../lib/phone";
import { fullPatientName } from "../lib/patientLookup";
import { Button, Input, Label, Modal } from "../components/ui";
import PatientSearchPicker from "../components/PatientSearchPicker";
import type { HospitalBed } from "./BedManagementPage";
import { doctorsInDepartment, useDoctorDirectory } from "../lib/doctorDirectory";
import AdmissionPayerFields, { EMPTY_PAYER, payerError, payerLabel } from "../components/AdmissionPayerFields";
import type { AdmissionPayer } from "../components/AdmissionPayerFields";
import type { IpRequest } from "../lib/useIpRequests";

type Props = {
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  onNavigate?: (pageId: string) => void;
  /** IP registrations waiting for admission, kept current by the app. */
  requests?: IpRequest[];
  onAdmitted?: () => void | Promise<unknown>;
};

type SelectedPatient = {
  uhid: string;
  patientName: string;
  ageGender: string;
  mobile: string;
};

/** Registration details shown with the selected patient and used to pre-fill the admission form. */
type RegisteredDetails = {
  bloodGroup?: string; allergies?: string; address?: string; insurance?: string; symptoms?: string; vitals?: string;
};

type DoctorOrder = {
  doctor: string;
  department: string;
  date: string;
};

const DEFAULT_ADMISSION_TYPES = [
  "Planned / Elective",
  "Emergency",
  "Day Care Surgery",
  "Inter-facility Transfer",
];

export default function InpatientAdmissionPage({ setNotice, onNavigate, requests = [], onAdmitted }: Props) {
  // The patient being admitted -- always an already-registered patient,
  // found by search. Registration itself happens once, at the Registration
  // Desk (AddPatientPage); this page only records the doctor's admission
  // order and allocates a bed, it never creates a new patient.
  const [selectedPatient, setSelectedPatient] = useState<SelectedPatient | null>(null);
  const [registered, setRegistered] = useState<RegisteredDetails | null>(null);
  const [doctorOrder, setDoctorOrder] = useState<DoctorOrder | null>(null);
  const [loadingOrder, setLoadingOrder] = useState(false);

  // Clinical Admission Details (the doctor's order, recorded by staff)
  // Departments and doctors come only from the Doctor Scheduling module.
  const { departments: scheduledDepartments, doctors: scheduledDoctors, loading: directoryLoading } = useDoctorDirectory();
  const [department, setDepartment] = useState("");
  const [consultingDoctor, setConsultingDoctor] = useState("");

  // Manageable admission types with localStorage persistence
  const [customAdmissionTypes, setCustomAdmissionTypes] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("hospai_custom_admission_types");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const saveCustomTypes = (types: string[]) => {
    setCustomAdmissionTypes(types);
    try {
      localStorage.setItem("hospai_custom_admission_types", JSON.stringify(types));
    } catch {
      // ignore
    }
  };

  const allAdmissionTypes = useMemo(() => {
    const combined = [...DEFAULT_ADMISSION_TYPES];
    for (const c of customAdmissionTypes) {
      if (!combined.includes(c)) combined.push(c);
    }
    return combined;
  }, [customAdmissionTypes]);

  const [admissionType, setAdmissionType] = useState("");
  const [isCustomTypeMode, setIsCustomTypeMode] = useState(false);
  const [isManageTypesOpen, setIsManageTypesOpen] = useState(false);
  const [newTypeInput, setNewTypeInput] = useState("");

  const [triagePriority, setTriagePriority] = useState<"" | "Critical" | "Urgent" | "Stable">("");
  const [reasonForAdmission, setReasonForAdmission] = useState("");
  const [expectedStay, setExpectedStay] = useState("");
  const [notes, setNotes] = useState("");
  // Who pays for this stay -- prefilled from the patient's insurance on record.
  const [payer, setPayer] = useState<AdmissionPayer>(EMPTY_PAYER);

  // Bed Allocation
  const [wardFilter, setWardFilter] = useState("All Wards");
  const [selectedBedNo, setSelectedBedNo] = useState("");
  const [availableBeds, setAvailableBeds] = useState<HospitalBed[]>([]);
  const [loadingBeds, setLoadingBeds] = useState(false);

  // Confirmed admission record, for the confirmation panel / slip printing
  const [admittedRecord, setAdmittedRecord] = useState<any>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadBeds = async () => {
    setLoadingBeds(true);
    try {
      const res = await apiFetch<{ beds: HospitalBed[] }>("/api/beds?status=available");
      setAvailableBeds(res.beds || []);
    } catch {
      // Fallback
    } finally {
      setLoadingBeds(false);
    }
  };

  useEffect(() => {
    void loadBeds();
    // App remounts a page right after navigating to it (key bump), so the first
    // instance can be discarded mid-fetch. Only consume the handoff once an
    // instance that is still mounted has applied it; otherwise leave it for the
    // next mount.
    let cancelled = false;
    const saved = localStorage.getItem("selected_admission_patient");
    if (saved) {
      apiFetch<any>(`/api/patients/${encodeURIComponent(saved)}`)
        .then((res) => {
          if (cancelled) return;
          const p = res?.patient || res;
          if (p && (p.patient_id || p.uhid)) {
            localStorage.removeItem("selected_admission_patient");
            void handleSelectPatient({
              uhid: p.patient_id || p.uhid,
              patientName: fullPatientName(p) || p.patient_id,
              ageGender: `${p.age ? p.age + " yrs" : "-"} / ${p.gender || "-"}`,
              mobile: p.phone ? formatPhone(p.phone_country_code, p.phone) : "-",
            });
            setNotice({ type: "success", message: `Registered patient ${fullPatientName(p) || p.patient_id} (${p.patient_id}) selected and their registration details filled in.` });
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, []);

  // The department/doctor from the patient's appointment stay selectable even if
  // that doctor has since gone on leave or the department was renamed.
  const departmentOptions = useMemo(() => {
    const list = [...scheduledDepartments];
    if (doctorOrder?.department && !list.some((d) => d.toLowerCase() === doctorOrder.department.toLowerCase())) list.push(doctorOrder.department);
    return list;
  }, [scheduledDepartments, doctorOrder]);

  const filteredDoctors = useMemo(() => {
    const list = doctorsInDepartment(scheduledDoctors, department).map((d) => ({ doctor_name: d.doctor_name, department: d.department }));
    if (
      doctorOrder?.doctor && doctorOrder.department.toLowerCase() === department.toLowerCase() &&
      !list.some((d) => d.doctor_name === doctorOrder.doctor)
    ) {
      list.push({ doctor_name: doctorOrder.doctor, department: doctorOrder.department });
    }
    return list;
  }, [scheduledDoctors, department, doctorOrder]);

  // Keep the doctor consistent with the department: clear a doctor from another
  // department, and pick the only doctor automatically when there is just one.
  useEffect(() => {
    if (directoryLoading) return;
    if (consultingDoctor && !filteredDoctors.some((d) => d.doctor_name === consultingDoctor)) {
      setConsultingDoctor(filteredDoctors.length === 1 ? filteredDoctors[0].doctor_name : "");
    } else if (!consultingDoctor && filteredDoctors.length === 1) {
      setConsultingDoctor(filteredDoctors[0].doctor_name);
    }
  }, [directoryLoading, filteredDoctors, consultingDoctor]);

  // Filtered available beds
  const displayBeds = useMemo(() => {
    if (wardFilter === "All Wards") return availableBeds;
    return availableBeds.filter((b) => b.ward.toLowerCase().includes(wardFilter.toLowerCase()));
  }, [availableBeds, wardFilter]);

  const chosenBed = availableBeds.find((b) => b.bed_no === selectedBedNo);

  // When staff selects a patient, look up their most recent IP pre-admission
  // appointment (booked at Registration Desk) so the department/doctor
  // fields reflect the doctor's actual order instead of an arbitrary
  // receptionist pick.
  const handleSelectPatient = async (pat: SelectedPatient) => {
    setSelectedPatient(pat);
    setAdmittedRecord(null);
    setDoctorOrder(null);
    setPayer(EMPTY_PAYER);
    setRegistered(null);
    // Details captured at registration: shown on the patient card and used to pre-fill the form.
    apiFetch<{ vitals?: any[] }>(`/api/patients/${encodeURIComponent(pat.uhid)}/vitals`)
      .then((vr) => {
        const v = (vr?.vitals || [])[0];
        if (!v) return;
        const text = [v.bp ? `BP ${v.bp}` : "", v.pulse ? `Pulse ${v.pulse}` : "", v.temperature ? `Temp ${v.temperature}` : "", v.spo2 ? `SpO2 ${v.spo2}%` : "",
                      v.weight ? `Weight ${v.weight} kg` : "", v.height ? `Height ${v.height} cm` : ""].filter(Boolean).join(" · ");
        if (text) setRegistered((prev) => ({ ...(prev || {}), vitals: text }));
      })
      .catch(() => {});
    apiFetch<any>(`/api/patients/${encodeURIComponent(pat.uhid)}`)
      .then((res) => {
        const p = res?.patient || res;
        if (p) {
          setRegistered((prev) => ({
            ...(prev || {}),
            bloodGroup: p.blood_group || undefined, allergies: p.allergies || undefined, address: p.address || undefined,
            insurance: p.insurance_provider ? `${p.insurance_provider}${p.insurance_policy_no ? ` (Policy ${p.insurance_policy_no})` : ""}` : undefined,
            symptoms: p.symptoms || undefined,
          }));
          // The symptoms taken at registration are the starting point for the reason for admission.
          if (p.symptoms) setReasonForAdmission((current) => current || String(p.symptoms));
        }
        if (p?.insurance_provider) {
          setPayer({
            payer_type: "insurance",
            insurance_provider: p.insurance_provider || "",
            insurance_policy_no: p.insurance_policy_no || "",
            insurance_preauth_no: "",
          });
        }
      })
      .catch(() => {});
    setLoadingOrder(true);
    try {
      const res = await apiFetch<{ appointments?: any[] }>(
        `/api/appointments?patient_id=${encodeURIComponent(pat.uhid)}`
      );
      const appts = res.appointments || [];
      const latest = appts[appts.length - 1];
      if (latest) {
        const order: DoctorOrder = {
          doctor: latest.doctor_name || "",
          department: latest.department || "",
          date: latest.appointment_date || "",
        };
        setDoctorOrder(order);
        if (order.department) setDepartment(order.department);
        if (order.doctor) setConsultingDoctor(order.doctor);
      }
    } catch {
      // No appointment found is a normal outcome, not an error -- staff can
      // still record the admission manually.
    } finally {
      setLoadingOrder(false);
    }
  };

  // Resets the working admission form fields (patient search, clinical order,
  // bed selection) without touching admittedRecord -- used both by the manual
  // "Clear Form" action and automatically right after a successful admission
  // so staff can move straight into the next patient without an extra click.
  const resetWorkingFields = () => {
    setSelectedPatient(null);
    setRegistered(null);
    setDoctorOrder(null);
    setDepartment("");
    setConsultingDoctor("");
    setAdmissionType("");
    setIsCustomTypeMode(false);
    setTriagePriority("");
    setReasonForAdmission("");
    setExpectedStay("");
    setNotes("");
    setPayer(EMPTY_PAYER);
    setSelectedBedNo("");
  };

  const handleClearForm = () => {
    resetWorkingFields();
    setAdmittedRecord(null);
    setNotice({ type: "info", message: "Admission form reset." });
  };

  // ==========================================
  // ADMIT ACTION -- records the doctor's clinical admission order and
  // allocates a bed for an already-registered patient.
  // ==========================================
  const handleCompleteAdmission = async () => {
    if (!selectedPatient?.uhid) {
      setNotice({ type: "warning", message: "Please search and select a registered patient first." });
      return;
    }
    if (!department) {
      setNotice({ type: "warning", message: "Please select an admitting clinical department." });
      return;
    }
    if (!consultingDoctor) {
      setNotice({ type: "warning", message: "Please select a consulting doctor." });
      return;
    }
    if (!admissionType.trim()) {
      setNotice({ type: "warning", message: "Please select the admission type." });
      return;
    }
    if (!triagePriority) {
      setNotice({ type: "warning", message: "Please select the clinical acuity / triage." });
      return;
    }
    if (!reasonForAdmission.trim()) {
      setNotice({ type: "warning", message: "Please enter the clinical reason for inpatient admission." });
      return;
    }
    const payerProblem = payerError(payer);
    if (payerProblem) {
      setNotice({ type: "warning", message: payerProblem });
      return;
    }

    setSubmitting(true);
    try {
      const noteLines = [
        `Admission type: ${admissionType}`,
        `Department: ${department}`,
        `Consulting doctor: ${consultingDoctor}`,
        `Triage Acuity: ${triagePriority}`,
        `Reason: ${reasonForAdmission.trim()}`,
        expectedStay ? `Expected stay: ${expectedStay} day(s)` : null,
        chosenBed ? `Allocated Bed: ${chosenBed.bed_no} (${chosenBed.ward})` : null,
        notes.trim() ? `Notes: ${notes.trim()}` : null,
      ].filter(Boolean);

      const admRes = await apiFetch<{ admission_id?: number }>(`/api/patients/${encodeURIComponent(selectedPatient.uhid)}/admissions`, {
        method: "POST",
        body: JSON.stringify({
          notes: noteLines.join(" | "),
          payer_type: payer.payer_type,
          insurance_provider: payer.insurance_provider.trim() || undefined,
          insurance_policy_no: payer.insurance_policy_no.trim() || undefined,
          insurance_preauth_no: payer.insurance_preauth_no.trim() || undefined,
        }),
      });

      if (chosenBed) {
        const stayDays = Math.max(1, Number(expectedStay) || 1);
        await apiFetch("/api/bed/allot", {
          method: "POST",
          body: JSON.stringify({
            patient_id: selectedPatient.uhid,
            ward: chosenBed.ward,
            room_no: chosenBed.room_no,
            bed_no: chosenBed.bed_no,
            amount_per_day: chosenBed.daily_rate,
            total_days: stayDays,
            total_amount: chosenBed.daily_rate * stayDays,
            admission_id: admRes.admission_id,
          }),
        });
      }

      const confirmedRecord = {
        uhid: selectedPatient.uhid,
        patientName: selectedPatient.patientName,
        ageGender: selectedPatient.ageGender,
        mobile: selectedPatient.mobile,
        admissionId: admRes.admission_id ? `ADM-${admRes.admission_id}` : "ADM-Confirmed",
        admissionDate: new Date().toLocaleString("en-IN"),
        department,
        doctor: consultingDoctor,
        admissionType,
        ward: chosenBed ? chosenBed.ward : "Awaiting Bed Allotment",
        bedNo: chosenBed ? chosenBed.bed_no : "Queued",
        roomNo: chosenBed ? chosenBed.room_no : "-",
        triagePriority,
        reason: reasonForAdmission,
        payer: payerLabel(payer),
        policyNo: payer.payer_type === "insurance" ? payer.insurance_policy_no : "",
        preauthNo: payer.payer_type === "insurance" ? payer.insurance_preauth_no : "",
      };

      setAdmittedRecord(confirmedRecord);
      // Admission is recorded -- clear the working form right away so the
      // next patient can be searched and admitted immediately instead of
      // requiring a manual "Clear Form" click first.
      resetWorkingFields();

      setNotice({
        type: "success",
        message: `Inpatient Admission confirmed for ${confirmedRecord.patientName} (${confirmedRecord.uhid}) with Bed ${confirmedRecord.bedNo}!`,
      });

      void loadBeds();
      void onAdmitted?.();
    } catch (err: any) {
      reportError(setNotice, err, "Failed to complete inpatient admission.");
    } finally {
      setSubmitting(false);
    }
  };

  // Print Inpatient Admission Slip
  const handlePrintSlip = () => {
    if (!admittedRecord?.uhid) {
      setNotice({ type: "warning", message: "Please complete the admission first before printing slip." });
      return;
    }
    const rec = admittedRecord;
    // The hospital's own logo when one is configured, otherwise the default HospAI logo (absolute URL: the print frame is a blob page).
    const slipLogo = getBranding()?.logo?.data_uri || `${window.location.origin}${import.meta.env.BASE_URL || "/"}logo.png`;
    const slipHtml = `
      <div data-hospai-shared-print-shell style="font-family: Arial, sans-serif; max-width: 520px; margin: 20px auto; padding: 24px; border: 2px solid #1B3B5A; border-radius: 10px;">
        <div style="display: flex; align-items: center; gap: 14px; border-bottom: 2px solid #1B3B5A; padding-bottom: 12px; margin-bottom: 16px;">
          <img src="${slipLogo}" alt="" style="width: 56px; height: 56px; object-fit: contain; flex: 0 0 auto; display: block;" />
          <div style="flex: 1; text-align: center;">
            <h2 style="margin: 0; color: #16324a;">${escapeBrandText(brandTitle())}</h2>
            <div style="font-size: 11px; color: #64748b; margin-top: 3px;">Inpatient Admission & Bed Allocation Slip</div>
          </div>
          <div style="width: 56px; flex: 0 0 auto;" aria-hidden="true"></div>
        </div>
        <div style="font-size: 13.5px; line-height: 1.8; color: #1e293b;">
          <div style="background: #f0fdf4; border: 1.5px solid #86efac; padding: 10px 14px; border-radius: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center;">
            <div>
              <div style="font-size: 10.5px; font-weight: 700; color: #15803d; text-transform: uppercase;">PATIENT UHID</div>
              <strong style="font-size: 17px; color: #1B3B5A; font-family: monospace;">${rec.uhid}</strong>
            </div>
            <div style="text-align: right;">
              <div style="font-size: 10.5px; font-weight: 700; color: #15803d; text-transform: uppercase;">ADMISSION #</div>
              <strong style="font-size: 15px; color: #15803d;">${rec.admissionId || "ADM-ACTIVE"}</strong>
            </div>
          </div>
          <div><strong>Admission Date:</strong> ${rec.admissionDate || new Date().toLocaleString("en-IN")}</div>
          <div><strong>Patient Name:</strong> ${rec.patientName}</div>
          <div><strong>Age / Gender:</strong> ${rec.ageGender}</div>
          <div><strong>Mobile:</strong> ${rec.mobile || "-"}</div>
          <div style="border-top: 1px dashed #cbd5e1; margin: 10px 0; padding-top: 8px;">
            <div><strong>Department:</strong> ${rec.department}</div>
            <div><strong>Consulting Doctor:</strong> ${rec.doctor}</div>
            <div><strong>Admission Type:</strong> ${rec.admissionType || "Planned / Elective"}</div>
            <div><strong>Ward:</strong> ${rec.ward}</div>
            <div><strong>Room / Bed No:</strong> ${rec.roomNo || "-"} / <span style="font-size: 15px; font-weight: 800; color: #2563eb;">${rec.bedNo}</span></div>
            <div><strong>Acuity:</strong> ${rec.triagePriority || "Stable"}</div>
            <div><strong>Reason:</strong> ${rec.reason || "-"}</div>
            <div><strong>Payer:</strong> ${rec.payer || "Self-pay"}${rec.policyNo ? ` (Policy ${rec.policyNo})` : ""}${rec.preauthNo ? ` · Pre-auth ${rec.preauthNo}` : ""}</div>
          </div>
        </div>
        <div style="text-align: center; margin-top: 18px; border-top: 1px solid #e2e8f0; padding-top: 10px; font-size: 11px; color: #64748b;">
          ${escapeBrandText(brandTitle())} · 24x7 Inpatient Care & Bed Management · Computer Generated Slip
        </div>
      </div>
    `;
    // The slip keeps its own layout (data-hospai-shared-print-shell); printViaIframe adds the standard page footer.
    printViaIframe(`<html><head><title>IP Admission Slip - ${rec.uhid}</title></head><body>${slipHtml}</body></html>`);
  };

  const handleShareWhatsAppSlip = () => {
    if (!admittedRecord?.uhid) {
      setNotice({ type: "warning", message: "Please complete the admission first before sharing the slip." });
      return;
    }
    const rec = admittedRecord;
    const parts = splitStoredPhone(rec.mobile);
    const waNumber = toWhatsAppNumber(parts.countryCode, parts.value);

    const lines = [
      `*HospAI Hospital - Inpatient Admission & Bed Allocation Slip*`,
      `----------------------------------------`,
      `Patient: ${rec.patientName} (UHID: ${rec.uhid})`,
      `Admission #: ${rec.admissionId || "ADM-ACTIVE"}`,
      `Admission Date: ${rec.admissionDate || new Date().toLocaleString("en-IN")}`,
      `Department: ${rec.department}`,
      `Consultant Doctor: ${rec.doctor}`,
      `Ward / Bed: ${rec.ward} · Bed ${rec.bedNo}`,
      rec.roomNo && rec.roomNo !== "-" ? `Room No: ${rec.roomNo}` : "",
      rec.triagePriority ? `Triage / Acuity: ${rec.triagePriority}` : "",
      `Payer: ${rec.payer || "Self-pay"}${rec.policyNo ? ` (Policy ${rec.policyNo})` : ""}`,
      `----------------------------------------`,
      `Please report to the assigned ward nursing station with this confirmation slip.`,
      `HospAI 24x7 Inpatient Care Team`,
    ].filter(Boolean);

    const text = lines.join("\n");
    const url = waNumber
      ? `https://wa.me/${waNumber}?text=${encodeURIComponent(text)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    window.open(url, "_blank", "noopener,noreferrer");
    setNotice({
      type: "success",
      message: waNumber ? `WhatsApp chat opened for ${parts.countryCode} ${parts.value}.` : "WhatsApp opened.",
    });
  };

  return (
    <div className="ip-adm-page">
      <div className="ip-adm-container">
        {/* Page Header */}
        <header className="ip-adm-header">
          <div>
            <div className="ip-adm-breadcrumbs">
              HospAI / IP Management / <strong style={{ color: "#181C1C" }}>Inpatient Admission</strong>
            </div>
            <h1 className="ip-adm-title">Inpatient Admission &amp; Bed Allocation</h1>
            <p className="ip-adm-subtitle">
              Search an already-registered patient, record the doctor's admission order, and allocate a hospital bed
            </p>
          </div>

          <div className="ip-adm-header-actions">
            <button
              type="button"
              className="ip-adm-btn-outline"
              onClick={() => onNavigate && onNavigate("inpatient-patients")}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#1B3B5A" strokeWidth="2" aria-hidden="true">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
              <span>View Active Inpatients</span>
            </button>
            <button
              type="button"
              className="ip-adm-btn-outline"
              onClick={() => onNavigate && onNavigate("bed-management")}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#1B3B5A" strokeWidth="2" aria-hidden="true">
                <path d="M2 4v16M2 8h18a2 2 0 0 1 2 2v10M2 17h20M6 8v9" />
              </svg>
              <span>Open Bed Management</span>
            </button>
          </div>
        </header>

        {requests.length > 0 && (
          <section aria-label="New inpatient registrations" role="status" className="ip-adm-card ip-adm-requests">
            <h2 className="ip-adm-requests-title">
              <MdNotificationsActive size={18} aria-hidden="true" />
              New inpatient registrations ({requests.length})
            </h2>
            <ul>
              {requests.map((r) => (
                <li key={r.admission_id}>
                  <span><strong>{r.patient_name}</strong> · {r.patient_id} · {r.age ? `${r.age} yrs` : "-"} / {r.gender || "-"}</span>
                  <button
                    type="button"
                    className="ip-adm-btn-outline"
                    onClick={() => void handleSelectPatient({
                      uhid: r.patient_id,
                      patientName: r.patient_name,
                      ageGender: `${r.age ? r.age + " yrs" : "-"} / ${r.gender || "-"}`,
                      mobile: r.phone || "-",
                    })}
                  >
                    Admit
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Step 1: Search Registered Patient */}
        <section
          aria-label="Search registered patient"
          className="ip-adm-card"
          style={{
            background: selectedPatient?.uhid ? "#F0FDF4" : "#FFFFFF",
            borderColor: selectedPatient?.uhid ? "#86EFAC" : "#D5DEE7",
          }}
        >
          <div className="ip-adm-card-head">
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span className="ip-adm-step-badge">1</span>
              <h2 className="ip-adm-card-title">Search Registered Patient</h2>
            </div>
            <span className="ip-adm-card-hint">Lookup by UHID, Name, or Mobile number</span>
          </div>

          <PatientSearchPicker
            onSelect={(pat) => {
              const fullPatName = fullPatientName(pat);
              void handleSelectPatient({
                uhid: pat.patient_id,
                patientName: fullPatName,
                ageGender: `${pat.age ? pat.age + " yrs" : ""} / ${pat.gender || ""}`,
                mobile: pat.phone ? formatPhone(pat.phone_country_code, pat.phone) : "",
              });
              setNotice({ type: "success", message: `Selected patient: ${fullPatName} (${pat.patient_id})` });
            }}
          />

          {selectedPatient?.uhid && (
            <div
              style={{
                background: "#F4F6F9",
                border: "1px solid #D5DEE7",
                borderRadius: "10px",
                padding: "12px 16px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "10px",
                flexWrap: "wrap",
              }}
            >
              <div>
                <strong style={{ fontSize: "15px", color: "#181C1C" }}>{selectedPatient.patientName}</strong>
                <div style={{ fontSize: "12.5px", color: "#434C56", marginTop: "3px" }}>
                  UHID: <span style={{ fontWeight: 700, color: "#1B3B5A" }}>{selectedPatient.uhid}</span> · {selectedPatient.ageGender} · Mobile: {selectedPatient.mobile}
                </div>
              </div>
              <Button variant="ghost" onClick={handleClearForm} style={{ fontSize: "12px" }}>
                Clear Selection
              </Button>
            </div>
          )}

          {selectedPatient?.uhid && registered && (registered.bloodGroup || registered.allergies || registered.address || registered.insurance || registered.symptoms || registered.vitals) && (
            <div style={{ background: "#FFFFFF", border: "1px solid #D5DEE7", borderRadius: "10px", padding: "12px 16px", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "8px 18px", fontSize: "12.5px" }}>
              {([
                ["Blood group", registered.bloodGroup], ["Allergies", registered.allergies], ["Symptoms at registration", registered.symptoms],
                ["Vitals at registration", registered.vitals], ["Insurance", registered.insurance], ["Address", registered.address],
              ] as [string, string | undefined][]).filter(([, v]) => v).map(([label, v]) => (
                <div key={label}>
                  <div style={{ fontSize: "10.5px", color: "#434C56", fontWeight: 700, textTransform: "uppercase" }}>{label}</div>
                  <div style={{ color: "#181C1C", fontWeight: 600 }}>{v}</div>
                </div>
              ))}
            </div>
          )}

          {selectedPatient?.uhid && !loadingOrder && (
            doctorOrder ? (
              <div style={{ background: "#E8F0F8", border: "1px solid #D5DEE7", borderRadius: "10px", padding: "10px 16px", fontSize: "13px", color: "#143554" }}>
                <strong>Doctor Consultation Found:</strong> Previous booking with <strong>{doctorOrder.doctor}</strong> ({doctorOrder.department}){doctorOrder.date ? ` on ${new Date(doctorOrder.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}` : ""}. Department and Doctor have been pre-filled below and can be adjusted if needed.
              </div>
            ) : (
              <div style={{ background: "#DCFCE7", border: "1px solid #86EFAC", borderRadius: "10px", padding: "10px 16px", fontSize: "13px", color: "#14532D" }}>
                <strong>Direct Inpatient Admission:</strong> Patient verified (UHID: <strong>{selectedPatient.uhid}</strong>). Select the admitting department, consulting doctor, and bed below to complete admission.
              </div>
            )
          )}
        </section>

        {/* Step 2: 2-Column Clinical Admission & Summary Workbench */}
        <div className="ip-adm-workbench">
          {/* Left Column: Admission Order + Bed Selection */}
          <div className="ip-adm-left-col">
            {/* Card A: Inpatient Clinical Admission Order */}
            <section aria-label="Inpatient clinical admission order" className="ip-adm-card">
              <div className="ip-adm-card-head ip-adm-card-head--bordered">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span className="ip-adm-step-badge">2</span>
                  <h2 className="ip-adm-card-title">Inpatient Clinical Admission Order</h2>
                </div>
                <span className="ip-adm-card-hint">Consultant, diagnosis &amp; payor</span>
              </div>

              {/* 2x2 Consultant & Triage Grid */}
              <div className="ip-adm-grid-2">
                <div className="ip-adm-field">
                  <label htmlFor="ip-dept" className="ip-adm-label">Admitting Department <span className="required-star">*</span></label>
                  <select
                    id="ip-dept"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="ip-adm-select"
                  >
                    <option value="">
                      {directoryLoading ? "Loading departments..." : departmentOptions.length === 0 ? "No departments -- add them in Doctor Scheduling" : "Select department"}
                    </option>
                    {departmentOptions.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="ip-adm-field">
                  <label htmlFor="ip-doctor" className="ip-adm-label">Consulting / Admitting Doctor <span className="required-star">*</span></label>
                  <select
                    id="ip-doctor"
                    value={consultingDoctor}
                    onChange={(e) => setConsultingDoctor(e.target.value)}
                    disabled={!department}
                    className="ip-adm-select"
                  >
                    <option value="">
                      {!department ? "Select department first" : filteredDoctors.length === 0 ? `No doctors scheduled in ${department}` : "Select doctor"}
                    </option>
                    {filteredDoctors.map((doc) => (
                      <option key={doc.doctor_name} value={doc.doctor_name}>
                        {doc.doctor_name} ({doc.department})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="ip-adm-field">
                  <div className="ip-adm-label-row" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                    <label htmlFor="ip-type" className="ip-adm-label">Admission Type <span className="required-star">*</span></label>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" }}>
                      <button
                        type="button"
                        onClick={() => setIsCustomTypeMode(!isCustomTypeMode)}
                        style={{ background: "none", border: "none", color: "#1B3B5A", fontWeight: 600, cursor: "pointer", padding: 0, fontSize: "12px" }}
                        title={isCustomTypeMode ? "Switch to dropdown" : "Type custom admission type"}
                      >
                        {isCustomTypeMode ? "Dropdown" : "Custom"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsManageTypesOpen(true)}
                        style={{ background: "none", border: "none", color: "#434C56", fontWeight: 500, cursor: "pointer", padding: 0, fontSize: "12px" }}
                        title="Manage available admission types"
                      >
                        Manage
                      </button>
                    </div>
                  </div>

                  {!isCustomTypeMode ? (
                    <select
                      id="ip-type"
                      value={admissionType}
                      onChange={(e) => {
                        if (e.target.value === "__CUSTOM__") {
                          setIsCustomTypeMode(true);
                        } else if (e.target.value === "__MANAGE__") {
                          setIsManageTypesOpen(true);
                        } else {
                          setAdmissionType(e.target.value);
                        }
                      }}
                      className="ip-adm-select"
                    >
                      <option value="">Select admission type</option>
                      {allAdmissionTypes.map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                      <option disabled>──────────</option>
                      <option value="__CUSTOM__">Type custom admission type...</option>
                      <option value="__MANAGE__">Manage admission types...</option>
                    </select>
                  ) : (
                    <div style={{ display: "flex", gap: "6px" }}>
                      <input
                        id="ip-type"
                        type="text"
                        value={admissionType}
                        onChange={(e) => setAdmissionType(e.target.value)}
                        placeholder="e.g. Maternity / Delivery..."
                        autoFocus
                        className="ip-adm-input"
                        style={{ flex: 1 }}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const trimmed = admissionType.trim();
                          if (trimmed && !allAdmissionTypes.includes(trimmed)) {
                            saveCustomTypes([...customAdmissionTypes, trimmed]);
                            setNotice({ type: "success", message: `Saved "${trimmed}" to admission types.` });
                          }
                          setIsCustomTypeMode(false);
                        }}
                        className="ip-adm-btn-outline"
                        style={{ padding: "6px 10px", fontSize: "12px", whiteSpace: "nowrap" }}
                        title="Save to options and return to dropdown"
                      >
                        Done
                      </button>
                    </div>
                  )}
                </div>

                <div className="ip-adm-field">
                  <label htmlFor="ip-acuity" className="ip-adm-label">Clinical Acuity / Triage</label>
                  <select
                    id="ip-acuity"
                    value={triagePriority}
                    onChange={(e) => setTriagePriority(e.target.value as any)}
                    className="ip-adm-select"
                  >
                    <option value="">Select acuity</option>
                    <option value="Critical">Critical (ICU Priority)</option>
                    <option value="Urgent">Urgent (High Dependency)</option>
                    <option value="Stable">Stable (Standard Ward)</option>
                  </select>
                </div>
              </div>

              {/* Reason & Expected Stay */}
              <div className="ip-adm-reason-row">
                <div className="ip-adm-field">
                  <label htmlFor="ip-reason" className="ip-adm-label">
                    Clinical Reason for Admission / Provisional Diagnosis <span className="required-star">*</span>
                  </label>
                  <input
                    id="ip-reason"
                    type="text"
                    value={reasonForAdmission}
                    onChange={(e) => setReasonForAdmission(e.target.value)}
                    placeholder="e.g. Acute exacerbation of COPD, Post-op monitoring, High grade fever investigation"
                    className="ip-adm-input"
                  />
                </div>

                <div className="ip-adm-field">
                  <label htmlFor="ip-stay" className="ip-adm-label">Expected Stay (Days)</label>
                  <input
                    id="ip-stay"
                    type="number"
                    min={1}
                    max={60}
                    value={expectedStay}
                    onChange={(e) => setExpectedStay(e.target.value)}
                    placeholder="e.g. 3"
                    className="ip-adm-input"
                    style={{ fontVariantNumeric: "tabular-nums" }}
                  />
                </div>
              </div>

              {/* Admission Directives */}
              <div className="ip-adm-field">
                <label htmlFor="ip-directives" className="ip-adm-label">
                  Admission Directives / Pre-Op Instructions (optional)
                </label>
                <textarea
                  id="ip-directives"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={2}
                  placeholder="Special instructions for nursing staff, dietary restrictions, baseline medications..."
                  className="ip-adm-textarea"
                />
              </div>

              {/* Payor Selection */}
              <div style={{ borderTop: "1px solid #D5DEE7", paddingTop: "12px" }}>
                <div style={{ marginBottom: "8px" }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#181C1C" }}>Payor for this Admission</div>
                  <div style={{ fontSize: "12px", color: "#434C56" }}>Can be updated later at IP Discharge Billing</div>
                </div>
                <AdmissionPayerFields value={payer} onChange={setPayer} />
              </div>
            </section>

            {/* Card B: Select Available Hospital Bed */}
            <section aria-label="Select available hospital bed" className="ip-adm-card">
              <div className="ip-adm-card-head ip-adm-card-head--bordered">
                <div>
                  <h2 className="ip-adm-card-title">Select Available Hospital Bed</h2>
                  <p style={{ margin: "2px 0 0", fontSize: "12px", color: "#434C56" }}>
                    Select from configured ICU, General Ward, and Single Room units
                  </p>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                  {["All Wards", "ICU", "General", "Single"].map((wf) => {
                    const active = wardFilter === wf;
                    return (
                      <button
                        key={wf}
                        type="button"
                        onClick={() => setWardFilter(wf)}
                        style={{
                          padding: "4px 10px",
                          borderRadius: "6px",
                          fontSize: "12px",
                          fontWeight: active ? 700 : 500,
                          border: active ? "1px solid #1B3B5A" : "1px solid #D5DEE7",
                          background: active ? "#1B3B5A" : "#FFFFFF",
                          color: active ? "#FFFFFF" : "#434C56",
                          cursor: "pointer",
                        }}
                      >
                        {wf}
                      </button>
                    );
                  })}
                </div>
              </div>

              {loadingBeds ? (
                <div style={{ padding: "20px", textAlign: "center", color: "#434C56", fontSize: "13px" }}>
                  Loading vacant hospital beds...
                </div>
              ) : displayBeds.length === 0 ? (
                <div style={{ padding: "20px", textAlign: "center", background: "#FEF3C7", border: "1px solid #FDE68A", borderRadius: "10px", color: "#78350F", fontSize: "13px" }}>
                  No available beds matching "{wardFilter}". Please add or clear beds from Bed Management.
                </div>
              ) : (
                <div className="ip-adm-bed-grid">
                  {displayBeds.map((bed) => {
                    const isSelected = selectedBedNo === bed.bed_no;
                    const isIcu = bed.ward.toLowerCase().includes("icu");
                    const isSingle = bed.ward.toLowerCase().includes("single");
                    const badgeColor = isIcu ? "#93000A" : isSingle ? "#0F1D2E" : "#78350F";
                    const badgeBg = isIcu ? "#FFDAD6" : isSingle ? "#E2EBF3" : "#FEF3C7";

                    return (
                      <button
                        key={bed.bed_no}
                        type="button"
                        onClick={() => setSelectedBedNo(isSelected ? "" : bed.bed_no)}
                        className={`ip-adm-bed-card ${isSelected ? "is-selected" : ""}`}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
                          <span
                            style={{
                              fontSize: "11px",
                              fontWeight: 700,
                              padding: "2px 8px",
                              borderRadius: "999px",
                              background: badgeBg,
                              color: badgeColor,
                              textTransform: "uppercase",
                              letterSpacing: "0.04em",
                            }}
                          >
                            {bed.ward}
                          </span>
                          {isSelected ? (
                            <span style={{ background: "#1B3B5A", color: "#FFFFFF", width: "18px", height: "18px", borderRadius: "999px", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "11px", fontWeight: 700 }}>
                              ✓
                            </span>
                          ) : (
                            <span style={{ width: "8px", height: "8px", borderRadius: "999px", background: "#15803D" }} aria-hidden="true" />
                          )}
                        </div>
                        <div style={{ fontSize: "15px", fontWeight: 700, color: "#181C1C", paddingTop: "4px" }}>
                          Bed {bed.bed_no}
                        </div>
                        <div style={{ fontSize: "12px", color: "#434C56", fontVariantNumeric: "tabular-nums" }}>
                          Room {bed.room_no} · ₹{bed.daily_rate.toLocaleString("en-IN")}/day
                        </div>
                        <div style={{ fontSize: "12px", color: "#15803D", fontWeight: 600, paddingTop: "4px" }}>
                          Available &amp; Ready
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {chosenBed && (
                <div style={{ background: "#DCFCE7", border: "1px solid #86EFAC", borderRadius: "10px", padding: "10px 14px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "13px", color: "#14532D" }}>
                  <span>
                    Selected Bed: <strong>{chosenBed.bed_no}</strong> ({chosenBed.ward} - Room {chosenBed.room_no}) · Daily Rate: <strong>₹{chosenBed.daily_rate.toLocaleString("en-IN")}/day</strong>
                  </span>
                  <Button variant="ghost" onClick={() => setSelectedBedNo("")} style={{ height: "28px", fontSize: "12px", color: "#14532D" }}>
                    Clear Bed
                  </Button>
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Sticky Admission Summary & Actions */}
          <div className="ip-adm-sticky-col">
            {/* Summary Card */}
            <section aria-label="Admission summary" className="ip-adm-card">
              <div className="ip-adm-card-head ip-adm-card-head--bordered" style={{ justifyContent: "flex-start" }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B3B5A" strokeWidth="2" aria-hidden="true">
                  <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
                  <rect x="9" y="3" width="6" height="4" rx="1" />
                  <line x1="9" y1="12" x2="15" y2="12" />
                  <line x1="9" y1="16" x2="13" y2="16" />
                </svg>
                <h2 className="ip-adm-card-title">Admission Summary</h2>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "10px", fontSize: "12.5px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span style={{ color: "#434C56" }}>Patient</span>
                  <strong style={{ color: "#181C1C", textAlign: "right" }}>
                    {selectedPatient?.patientName || "Not selected"}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span style={{ color: "#434C56" }}>Department</span>
                  <strong style={{ color: "#181C1C", textAlign: "right" }}>
                    {department || "—"}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span style={{ color: "#434C56" }}>Admitting Doctor</span>
                  <strong style={{ color: "#181C1C", textAlign: "right" }}>
                    {consultingDoctor || "—"}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span style={{ color: "#434C56" }}>Payor Type</span>
                  <span
                    style={{
                      fontSize: "11px",
                      fontWeight: 700,
                      padding: "2px 8px",
                      borderRadius: "999px",
                      background: "#E2EBF3",
                      color: "#0F1D2E",
                    }}
                  >
                    {payer.payer_type === "insurance" ? (payer.insurance_provider || "Insurance") : "Self-pay"}
                  </span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", borderTop: "1px solid #D5DEE7", paddingTop: "10px" }}>
                  <span style={{ color: "#434C56" }}>Selected Bed</span>
                  <strong style={{ color: "#1B3B5A", textAlign: "right" }}>
                    {chosenBed ? `Bed ${chosenBed.bed_no} (${chosenBed.ward})` : "None selected"}
                  </strong>
                </div>
              </div>
            </section>

            {/* Action Card */}
            <section aria-label="Admission actions" className="ip-adm-card" style={{ gap: "8px" }}>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleCompleteAdmission()}
                className="ip-adm-btn-primary"
                style={{ width: "100%" }}
              >
                <span>{submitting ? "Processing IP Admission…" : "Complete Admission & Allocate Bed"}</span>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="12 5 19 12 12 19" />
                </svg>
              </button>

              <div className="resp-grid-2" style={{ gap: "8px" }}>
                <button
                  type="button"
                  onClick={handlePrintSlip}
                  className="ip-adm-btn-outline"
                  style={{ padding: "6px 10px", fontSize: "12px" }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#1B3B5A" strokeWidth="2" aria-hidden="true">
                    <polyline points="6 9 6 2 18 2 18 9" />
                    <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                    <rect x="6" y="14" width="12" height="8" />
                  </svg>
                  <span>Print Slip</span>
                </button>

                <button
                  type="button"
                  onClick={handleShareWhatsAppSlip}
                  className="ip-adm-btn-outline"
                  style={{ padding: "6px 10px", fontSize: "12px" }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#1B3B5A" strokeWidth="2" aria-hidden="true">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                  </svg>
                  <span>Share WhatsApp</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleClearForm}
                className="ip-adm-btn-outline"
                style={{ width: "100%", padding: "6px 10px", fontSize: "12px", background: "#EFF3F7", color: "#434C56" }}
              >
                <span>Clear Form</span>
              </button>
            </section>
          </div>
        </div>
      </div>

      {/* Success confirmation -- the working form is already cleared for the
          next patient by this point, so dismissing this just closes it. */}
      {admittedRecord?.uhid && (
        <Modal
          open={!!admittedRecord?.uhid}
          onClose={() => setAdmittedRecord(null)}
          title="Inpatient Admission Confirmed"
        >
          <div style={{ padding: "0.5rem 0", maxWidth: "480px" }}>
            <div style={{ textAlign: "center", marginBottom: "1rem" }}>
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "52px",
                  height: "52px",
                  borderRadius: "50%",
                  background: "#dcfce7",
                  color: "#16a34a",
                  fontSize: "26px",
                  marginBottom: "8px",
                }}
              >
                ✓
              </div>
              <p style={{ margin: 0, fontSize: "0.85rem", color: "#64748b" }}>
                Bed allocated and admission order recorded on the patient's account.
              </p>
            </div>

            <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: "10px", padding: "1rem", marginBottom: "1.25rem", fontSize: "0.85rem" }}>
              <div className="resp-grid-2" style={{ gap: "0.5rem" }}>
                <div>Patient: <strong>{admittedRecord.patientName}</strong></div>
                <div>UHID: <strong>{admittedRecord.uhid}</strong></div>
                <div>Admission #: <strong>{admittedRecord.admissionId}</strong></div>
                <div>Ward / Bed: <strong>{admittedRecord.ward} · {admittedRecord.bedNo}</strong></div>
                <div>Department: <strong>{admittedRecord.department}</strong></div>
                <div>Doctor: <strong>{admittedRecord.doctor}</strong></div>
                <div>Admission Type: <strong>{admittedRecord.admissionType || "Planned / Elective"}</strong></div>
                <div>Payer: <strong>{admittedRecord.payer || "Self-pay"}{admittedRecord.policyNo ? ` (Policy ${admittedRecord.policyNo})` : ""}</strong></div>
              </div>
            </div>

            <div style={{ display: "flex", gap: "0.75rem", justifyContent: "flex-end", flexWrap: "wrap" }}>
              <Button type="button" variant="secondary" onClick={handlePrintSlip}>
                🖨️ Print Admission Slip
              </Button>
              <Button
                type="button"
                style={{ background: "#25D366", borderColor: "#25D366", color: "#ffffff", fontWeight: 700 }}
                onClick={handleShareWhatsAppSlip}
              >
                💬 WhatsApp Slip
              </Button>
              <Button
                type="button"
                className="primary"
                style={{ background: "#2563eb", borderColor: "#2563eb", fontWeight: 700 }}
                onClick={() => setAdmittedRecord(null)}
              >
                Admit Next Patient ➔
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Manage Admission Types Modal */}
      <Modal
        open={isManageTypesOpen}
        onClose={() => setIsManageTypesOpen(false)}
        title="Manage Inpatient Admission Types"
      >
        <div style={{ padding: "0.25rem 0", maxWidth: "480px" }}>
          <p style={{ fontSize: "13px", color: "#64748b", margin: "0 0 14px" }}>
            Add, select, or remove custom admission types. These options appear in the Admission Type selector.
          </p>

          <div style={{ display: "flex", gap: "8px", marginBottom: "16px" }}>
            <Input
              placeholder="New admission type (e.g. Maternity / Delivery)"
              value={newTypeInput}
              onChange={(e) => setNewTypeInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  const val = newTypeInput.trim();
                  if (val) {
                    if (allAdmissionTypes.includes(val)) {
                      setNotice({ type: "warning", message: `"${val}" already exists.` });
                    } else {
                      saveCustomTypes([...customAdmissionTypes, val]);
                      setAdmissionType(val);
                      setNewTypeInput("");
                      setNotice({ type: "success", message: `Added "${val}".` });
                    }
                  }
                }
              }}
              style={{ flex: 1 }}
            />
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                const val = newTypeInput.trim();
                if (val) {
                  if (allAdmissionTypes.includes(val)) {
                    setNotice({ type: "warning", message: `"${val}" already exists.` });
                  } else {
                    saveCustomTypes([...customAdmissionTypes, val]);
                    setAdmissionType(val);
                    setNewTypeInput("");
                    setNotice({ type: "success", message: `Added "${val}".` });
                  }
                }
              }}
            >
              + Add
            </Button>
          </div>

          <div style={{ maxHeight: "240px", overflowY: "auto", border: "1px solid #e2e8f0", borderRadius: "8px", padding: "4px" }}>
            {allAdmissionTypes.map((t) => {
              const isCustom = customAdmissionTypes.includes(t);
              const isSelected = admissionType === t;
              return (
                <div
                  key={t}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "8px 12px",
                    borderRadius: "6px",
                    background: isSelected ? "#eff6ff" : "transparent",
                    borderBottom: "1px solid #f1f5f9",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span style={{ fontWeight: isSelected ? 700 : 500, color: isSelected ? "#1d4ed8" : "#0f172a", fontSize: "13.5px" }}>
                      {t}
                    </span>
                    {!isCustom && <span style={{ fontSize: "10px", background: "#f1f5f9", color: "#64748b", padding: "1px 6px", borderRadius: "4px" }}>Standard</span>}
                    {isCustom && <span style={{ fontSize: "10px", background: "#e0f2fe", color: "#0369a1", padding: "1px 6px", borderRadius: "4px" }}>Custom</span>}
                  </div>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    <Button
                      type="button"
                      variant={isSelected ? "primary" : "secondary"}
                      size="sm"
                      onClick={() => {
                        setAdmissionType(t);
                        setIsCustomTypeMode(false);
                        setIsManageTypesOpen(false);
                      }}
                      style={{ fontSize: "11px", padding: "2px 8px" }}
                    >
                      {isSelected ? "Selected" : "Select"}
                    </Button>
                    {isCustom && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = customAdmissionTypes.filter((x) => x !== t);
                          saveCustomTypes(next);
                          if (admissionType === t) {
                            setAdmissionType("");
                          }
                        }}
                        style={{
                          background: "none",
                          border: "none",
                          color: "#ef4444",
                          cursor: "pointer",
                          fontSize: "14px",
                          padding: "2px 6px",
                        }}
                        title="Delete this custom type"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", marginTop: "16px" }}>
            {customAdmissionTypes.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  saveCustomTypes([]);
                  setAdmissionType("");
                  setNotice({ type: "info", message: "Reset to default types." });
                }}
                style={{ color: "#64748b" }}
              >
                Reset to default types
              </Button>
            ) : <div />}
            <Button
              type="button"
              variant="secondary"
              onClick={() => setIsManageTypesOpen(false)}
            >
              Done
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
