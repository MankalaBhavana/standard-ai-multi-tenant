import React, { useState, useEffect, useMemo } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { Notice, PreBookingRecord } from "../types";
import { apiFetch, reportError } from "../lib/api";
import { calculateAgeFromDob } from "../lib/format";
import { useDoctorDirectory, doctorsInDepartment, isDoctorUnavailable } from "../lib/doctorDirectory";
import PhoneInput from "../components/PhoneInput";
import { formatPhone, toWhatsAppNumber, COUNTRY_CODE_RULES } from "../lib/phone";
import { Modal } from "../components/ui";
import { titleChoices, useTitleOptions } from "../lib/titleOptions";
import { ManageTitlesButton } from "../components/TitleManager";

type Props = {
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  onNavigate?: (pageId: string) => void;
};


/** Clamp a typed hour/minute into range and zero-pad it ("7" -> "07", "" -> min). */
function normalizeTimePart(value: string, min: number, max: number): string {
  const n = parseInt(value, 10);
  const v = Number.isNaN(n) ? min : Math.min(max, Math.max(min, n));
  return String(v).padStart(2, "0");
}

export default function PreBookingPage({ setNotice, onNavigate }: Props) {
  // Tabs: 'book' | 'list'
  const [activeTab, setActiveTab] = useState<"book" | "list">("book");

  // Doctor & Department directory
  const { departments, doctors: doctorList, loading: directoryLoading } = useDoctorDirectory();

  // Tab 1 Form State
  const [title, setTitle] = useState("");
  const titleOptions = useTitleOptions();
  // Existing registered patient chosen for this pre-booking (UHID is saved with it)
  const [existingUhid, setExistingUhid] = useState("");
  const [lookupQuery, setLookupQuery] = useState("");
  const [lookupResults, setLookupResults] = useState<any[]>([]);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [patientName, setPatientName] = useState("");
  const [phoneCountryCode, setPhoneCountryCode] = useState("+91");
  const [phone, setPhone] = useState("");
  const [dob, setDob] = useState("");
  const [age, setAge] = useState("");
  const [gender, setGender] = useState("");
  const [email, setEmail] = useState("");
  const [appointmentDate, setAppointmentDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [timeHour, setTimeHour] = useState("10");
  const [timeMinute, setTimeMinute] = useState("00");
  const [timePeriod, setTimePeriod] = useState<"AM" | "PM">("AM");
  const [department, setDepartment] = useState("");
  const [doctorName, setDoctorName] = useState("");
  const [reason, setReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Tab 2 List & Calendar State
  const [preBookings, setPreBookings] = useState<PreBookingRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [selectedCalendarDate, setSelectedCalendarDate] = useState<string | null>(null);

  // Calendar Month Navigation
  const [currentCalendarMonth, setCurrentCalendarMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  // WhatsApp Follow-up Modal State
  const [whatsAppModalOpen, setWhatsAppModalOpen] = useState(false);
  const [selectedFollowUpItem, setSelectedFollowUpItem] = useState<PreBookingRecord | null>(null);
  const [customWhatsAppMsg, setCustomWhatsAppMsg] = useState("");

  // Reschedule Modal State
  const [rescheduleItem, setRescheduleItem] = useState<PreBookingRecord | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [rescheduleHour, setRescheduleHour] = useState("10");
  const [rescheduleMinute, setRescheduleMinute] = useState("00");
  const [reschedulePeriod, setReschedulePeriod] = useState<"AM" | "PM">("AM");
  const [rescheduleSaving, setRescheduleSaving] = useState(false);

  const openReschedule = (item: PreBookingRecord) => {
    const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec((item.appointment_time || "").trim());
    setRescheduleDate(item.appointment_date || new Date().toISOString().split("T")[0]);
    setRescheduleHour(m ? String(parseInt(m[1], 10)) : "10");
    setRescheduleMinute(m ? m[2] : "00");
    setReschedulePeriod(m ? (m[3].toUpperCase() as "AM" | "PM") : "AM");
    setRescheduleItem(item);
  };

  const handleReschedule = async () => {
    if (!rescheduleItem) return;
    if (!rescheduleDate) {
      setNotice({ type: "warning", message: "Please choose a new appointment date." });
      return;
    }
    setRescheduleSaving(true);
    try {
      await apiFetch(`/api/pre-bookings/${rescheduleItem.id}`, {
        method: "PUT",
        body: JSON.stringify({
          appointment_date: rescheduleDate,
          appointment_time: `${rescheduleHour}:${rescheduleMinute} ${reschedulePeriod}`,
        }),
      });
      setNotice({ type: "success", message: `Appointment for ${rescheduleItem.patient_name} rescheduled.` });
      setRescheduleItem(null);
      void loadPreBookings();
    } catch (err) {
      reportError(setNotice, err);
    } finally {
      setRescheduleSaving(false);
    }
  };

  // Auto-calculate Age when DOB changes
  const handleDobChange = (val: string) => {
    setDob(val);
    if (val) {
      const calculated = calculateAgeFromDob(val);
      setAge(calculated);
    }
  };

  // Filtered doctors for selected department
  const filteredDoctors = useMemo(() => {
    return doctorsInDepartment(doctorList, department);
  }, [doctorList, department]);

  // Load pre-bookings from backend
  const loadPreBookings = async () => {
    setLoadingList(true);
    try {
      const params = new URLSearchParams();
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      if (statusFilter && statusFilter !== "all") params.set("status", statusFilter);
      if (selectedCalendarDate) params.set("date", selectedCalendarDate);

      const res = await apiFetch<{ pre_bookings: PreBookingRecord[] }>(`/api/pre-bookings?${params.toString()}`);
      setPreBookings(res.pre_bookings || []);
    } catch (err) {
      reportError(setNotice, err);
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    if (activeTab === "list") {
      void loadPreBookings();
    }
  }, [activeTab, statusFilter, selectedCalendarDate]);

  // Debounced search
  useEffect(() => {
    if (activeTab !== "list") return;
    const timer = setTimeout(() => {
      void loadPreBookings();
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Handle Form Submission
  const handleBookAppointment = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!patientName.trim()) {
      setNotice({ type: "warning", message: "Patient Name is mandatory." });
      return;
    }

    const cleanDigits = phone.replace(/\D/g, "");
    if (!cleanDigits) {
      setNotice({ type: "warning", message: "Mobile Number is mandatory." });
      return;
    }

    const rule = COUNTRY_CODE_RULES[phoneCountryCode] || COUNTRY_CODE_RULES["+91"];
    if (cleanDigits.length < rule.min || cleanDigits.length > rule.max) {
      setNotice({
        type: "warning",
        message: `${rule.label} mobile number must be ${rule.max} digits.`,
      });
      return;
    }

    const selectedDoc = doctorName ? doctorList.find((d) => d.doctor_name === doctorName) : undefined;
    if (selectedDoc && isDoctorUnavailable(selectedDoc)) {
      setNotice({
        type: "warning",
        message: `Doctor ${doctorName} is unavailable (${selectedDoc.status === "full" ? "Full" : selectedDoc.status}). Please select another doctor.`,
      });
      return;
    }

    const appointmentTimeStr = `${normalizeTimePart(timeHour, 1, 12)}:${normalizeTimePart(timeMinute, 0, 59)} ${timePeriod}`;

    setIsSubmitting(true);
    try {
      const payload = {
        patient_name: `${title ? `${title}. ` : ""}${patientName.trim()}`,
        patient_id: existingUhid || undefined,
        phone: cleanDigits,
        phone_country_code: phoneCountryCode,
        dob: dob || undefined,
        age: age ? parseInt(age, 10) : undefined,
        gender: gender || undefined,
        email: email.trim() || undefined,
        appointment_date: appointmentDate || undefined,
        appointment_time: appointmentTimeStr,
        department: department || undefined,
        doctor_name: doctorName || undefined,
        reason: reason.trim() || undefined,
      };

      const res = await apiFetch<{ message: string; pre_booking: PreBookingRecord }>("/api/pre-bookings", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      setNotice({
        type: "success",
        message: `Appointment successfully pre-booked for ${patientName}! (Booking ID #${res.pre_booking.id})`,
      });

      // Reset form
      setTitle("");
      setExistingUhid("");
      setGender("");
      setPatientName("");
      setPhone("");
      setDob("");
      setAge("");
      setEmail("");
      setReason("");

      // Switch to list tab to inspect
      setActiveTab("list");
      void loadPreBookings();
    } catch (err) {
      reportError(setNotice, err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLookupPatient = async () => {
    const q = lookupQuery.trim();
    if (!q) return;
    setLookupBusy(true);
    try {
      const res = await apiFetch<{ patients?: any[] }>(`/api/patients?q=${encodeURIComponent(q)}`);
      const list = res.patients || [];
      setLookupResults(list);
      if (list.length === 0) setNotice({ type: "info", message: `No registered patient found for "${q}". Fill in the details to pre-book a new patient.` });
    } catch (err) {
      reportError(setNotice, err);
    } finally {
      setLookupBusy(false);
    }
  };

  const handlePickExistingPatient = (pt: any) => {
    const m = String(pt.name || "").trim().match(/^(Mr|Mrs|Ms)\.?\s+(.*)$/i);
    const t = m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : "";
    setTitle(t);
    setPatientName([m ? m[2] : pt.name, pt.last_name].filter(Boolean).join(" ").trim());
    setPhone(String(pt.phone || "").replace(/\D/g, "").slice(-10));
    if (pt.phone_country_code) setPhoneCountryCode(pt.phone_country_code);
    setDob(pt.dob || "");
    setGender(pt.gender || "");
    setAge(pt.dob ? String(calculateAgeFromDob(pt.dob)) : pt.age ? String(pt.age) : "");
    setEmail(pt.email || "");
    setExistingUhid(pt.patient_id || "");
    setLookupResults([]);
    setLookupQuery("");
  };

  const handleResetForm = () => {
    setGender("");
    setExistingUhid("");
    setLookupResults([]);
    setLookupQuery("");
    setTitle("");
      setPatientName("");
    setPhone("");
    setPhoneCountryCode("+91");
    setDob("");
    setAge("");
    setEmail("");
    setAppointmentDate(new Date().toISOString().split("T")[0]);
    setTimeHour("10");
    setTimeMinute("00");
    setTimePeriod("AM");
    setDepartment("");
    setDoctorName("");
    setReason("");
    setNotice({ type: "info", message: "Form has been cleared." });
  };

  // Create Patient Data Flow
  const handleCreatePatient = (item: PreBookingRecord) => {
    try {
      sessionStorage.setItem("hospai_prefill_prebooking", JSON.stringify(item));
      setNotice({
        type: "info",
        message: `Transferring ${item.patient_name}'s pre-booking to official Patient Registration...`,
      });
      if (onNavigate) {
        onNavigate("add");
      } else {
        window.location.href = "/add";
      }
    } catch (e) {
      console.error("Failed to store pre-booking in session storage:", e);
    }
  };

  // WhatsApp Follow-up action
  const handleOpenWhatsAppModal = (item: PreBookingRecord) => {
    setSelectedFollowUpItem(item);
    const patientName = item.patient_name || "Patient";
    const appointmentDate = item.appointment_date || "scheduled date";
    const appointmentTime = item.appointment_time || "scheduled time";
    const doctorName = item.doctor_name
      ? item.doctor_name.replace(/^dr\.?\s*/i, "")
      : "our Specialist";

    const msg = `Dear ${patientName},\n\nThis is a gentle reminder regarding your upcoming pre-booked appointment at HospAI Hospital on ${appointmentDate} at ${appointmentTime} with Dr. ${doctorName}. \n\nPlease reply with "CONFIRM" to secure your slot or "RESCHEDULE" if you need to modify the timing. \n\nWe look forward to serving you. \nWarm regards,  \nHospAI Patient Care Team`;

    setCustomWhatsAppMsg(msg);
    setWhatsAppModalOpen(true);
  };

  const handleSendWhatsApp = () => {
    if (!selectedFollowUpItem) return;
    const waNumber = toWhatsAppNumber(
      selectedFollowUpItem.phone_country_code || "+91",
      selectedFollowUpItem.phone
    );
    if (!waNumber) {
      setNotice({ type: "warning", message: "Invalid phone number for WhatsApp." });
      return;
    }
    const url = `https://wa.me/${waNumber}?text=${encodeURIComponent(customWhatsAppMsg)}`;
    window.open(url, "_blank");
    setWhatsAppModalOpen(false);
    setNotice({ type: "success", message: `WhatsApp follow-up opened for ${selectedFollowUpItem.patient_name}.` });
  };

  // Cancel Pre-booking
  const handleCancelBooking = async (id: number) => {
    if (!window.confirm("Are you sure you want to cancel this pre-booked appointment?")) return;
    try {
      await apiFetch(`/api/pre-bookings/${id}`, { method: "DELETE" });
      setNotice({ type: "info", message: "Pre-booking marked as Cancelled." });
      void loadPreBookings();
    } catch (err) {
      reportError(setNotice, err);
    }
  };

  // Calendar Calculations
  const calendarYear = currentCalendarMonth.getFullYear();
  const calendarMonthIndex = currentCalendarMonth.getMonth();

  const calendarDays = useMemo(() => {
    const firstDayOfMonth = new Date(calendarYear, calendarMonthIndex, 1);
    const lastDayOfMonth = new Date(calendarYear, calendarMonthIndex + 1, 0);

    const startDayOfWeek = firstDayOfMonth.getDay(); // 0 is Sun
    const totalDays = lastDayOfMonth.getDate();

    // Map counts of bookings by date string (YYYY-MM-DD)
    const countsMap: Record<string, number> = {};
    preBookings.forEach((b) => {
      if (b.appointment_date) {
        countsMap[b.appointment_date] = (countsMap[b.appointment_date] || 0) + 1;
      }
    });

    const days: Array<{
      dateStr: string;
      dayNum: number;
      isCurrentMonth: boolean;
      isToday: boolean;
      count: number;
    }> = [];

    // Prev month padding
    const prevMonthLastDay = new Date(calendarYear, calendarMonthIndex, 0).getDate();
    for (let i = startDayOfWeek - 1; i >= 0; i--) {
      const d = prevMonthLastDay - i;
      const m = calendarMonthIndex === 0 ? 12 : calendarMonthIndex;
      const y = calendarMonthIndex === 0 ? calendarYear - 1 : calendarYear;
      const dateStr = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      days.push({
        dateStr,
        dayNum: d,
        isCurrentMonth: false,
        isToday: false,
        count: countsMap[dateStr] || 0,
      });
    }

    const todayStr = new Date().toISOString().split("T")[0];

    // Current month days
    for (let d = 1; d <= totalDays; d++) {
      const dateStr = `${calendarYear}-${String(calendarMonthIndex + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      days.push({
        dateStr,
        dayNum: d,
        isCurrentMonth: true,
        isToday: dateStr === todayStr,
        count: countsMap[dateStr] || 0,
      });
    }

    // Next month padding to make full weeks
    const remaining = (7 - (days.length % 7)) % 7;
    for (let d = 1; d <= remaining; d++) {
      const m = calendarMonthIndex === 11 ? 1 : calendarMonthIndex + 2;
      const y = calendarMonthIndex === 11 ? calendarYear + 1 : calendarYear;
      const dateStr = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      days.push({
        dateStr,
        dayNum: d,
        isCurrentMonth: false,
        isToday: false,
        count: countsMap[dateStr] || 0,
      });
    }

    return days;
  }, [calendarYear, calendarMonthIndex, preBookings]);

  const monthNames = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];

  const handlePrevMonth = () => {
    setCurrentCalendarMonth(new Date(calendarYear, calendarMonthIndex - 1, 1));
  };

  const handleNextMonth = () => {
    setCurrentCalendarMonth(new Date(calendarYear, calendarMonthIndex + 1, 1));
  };

  const handleTodayMonth = () => {
    const now = new Date();
    setCurrentCalendarMonth(new Date(now.getFullYear(), now.getMonth(), 1));
    setSelectedCalendarDate(now.toISOString().split("T")[0]);
  };

  // Stats summary for pre-bookings
  const statsSummary = useMemo(() => {
    const total = preBookings.length;
    const confirmed = preBookings.filter((b) => (b.status || "").toLowerCase() === "confirmed").length;
    const registered = preBookings.filter((b) => (b.status || "").toLowerCase() === "registered").length;
    const cancelled = preBookings.filter((b) => (b.status || "").toLowerCase() === "cancelled").length;
    return { total, confirmed, registered, cancelled };
  }, [preBookings]);

  return (
    <div className="prebooking-page-root" style={{ padding: "24px 32px", maxWidth: "1440px", margin: "0 auto", color: "#181C1C" }}>
      {/* Top Header & Breadcrumbs */}
      <div style={{ marginBottom: "20px", paddingBottom: "16px", borderBottom: "1px solid #D5DEE7" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: "#434C56", marginBottom: "6px" }}>
          <span>HospAI</span>
          <span style={{ color: "#6B7682" }}>/</span>
          <span>OP Management</span>
          <span style={{ color: "#6B7682" }}>/</span>
          <span style={{ color: "#1B3B5A", fontWeight: 600 }}>Pre-booking</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
          <div>
            <h1 style={{ fontSize: "24px", fontWeight: 600, margin: 0, color: "#181C1C", fontFamily: "var(--font-heading)" }}>
              Pre-booking Management
            </h1>
            <p style={{ margin: "4px 0 0", fontSize: "14px", color: "#434C56" }}>
              Fast-track patient pre-registration and appointment booking before formal hospital admission.
            </p>
          </div>

          {/* Quick Tab Switcher */}
          <div
            className="prebooking-tab-switcher"
            style={{
              display: "inline-flex",
              alignItems: "center",
              flexWrap: "wrap",
              maxWidth: "100%",
              background: "#FFFFFF",
              borderRadius: "14px",
              padding: "4px",
              gap: "4px",
              border: "1px solid #D5DEE7",
              boxShadow: "0 1px 2px rgba(15, 29, 46, 0.05)",
            }}
          >
            <button
              type="button"
              onClick={() => setActiveTab("book")}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "8px 14px",
                borderRadius: "10px",
                border: "none",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
                background: activeTab === "book" ? "#1B3B5A" : "transparent",
                color: activeTab === "book" ? "#FFFFFF" : "#434C56",
                boxShadow: activeTab === "book" ? "0 1px 3px rgba(15, 29, 46, 0.14)" : "none",
                transition: "all 120ms ease-out",
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="18" rx="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
                <path d="M12 14v4" />
                <path d="M10 16h4" />
              </svg>
              <span>Book a New Pre-Appointment</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("list");
                void loadPreBookings();
              }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "8px 14px",
                borderRadius: "10px",
                border: "none",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
                background: activeTab === "list" ? "#1B3B5A" : "transparent",
                color: activeTab === "list" ? "#FFFFFF" : "#434C56",
                boxShadow: activeTab === "list" ? "0 1px 3px rgba(15, 29, 46, 0.14)" : "none",
                transition: "all 120ms ease-out",
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 11l3 3L22 4" />
                <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
              </svg>
              <span>List of Pre-booked Patients</span>
              {statsSummary.confirmed > 0 && (
                <span
                  style={{
                    background: activeTab === "list" ? "#143554" : "#1B3B5A",
                    color: "#FFFFFF",
                    fontSize: "11px",
                    fontWeight: 700,
                    padding: "2px 7px",
                    borderRadius: "10px",
                  }}
                >
                  {statsSummary.confirmed}
                </span>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: QUICK APPOINTMENT BOOKING FORM */}
      {/* ========================================================================= */}
      {activeTab === "book" && (
        <div
          style={{
            background: "#ffffff",
            borderRadius: "14px",
            border: "1px solid #e2e8f0",
            boxShadow: "0 4px 16px rgba(16, 42, 67, 0.05)",
            overflow: "hidden",
          }}
        >
          {/* Card Header */}
          <div
            style={{
              padding: "18px 24px",
              background: "linear-gradient(90deg, #102a43 0%, #1e3a5f 100%)",
              color: "#ffffff",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "8px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <div
                style={{
                  width: "36px",
                  height: "36px",
                  borderRadius: "8px",
                  background: "rgba(255, 255, 255, 0.15)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "18px",
                }}
              >
                📝
              </div>
              <div>
                <h2 style={{ fontSize: "16px", fontWeight: 700, margin: 0, color: "#ffffff" }}>
                  Pre-Appointment Booking Form
                </h2>
                <p style={{ margin: "2px 0 0", fontSize: "12.5px", color: "#e2e8f0" }}>
                  Fields with <span style={{ color: "#fca5a5", fontWeight: 700 }}>*</span> are mandatory for pre-booking
                </p>
              </div>
            </div>

            <div style={{ display: "flex", gap: "10px" }}>
              <button
                type="button"
                onClick={() => {
                  setActiveTab("list");
                  void loadPreBookings();
                }}
                style={{
                  background: "rgba(255,255,255,0.12)",
                  border: "1px solid rgba(255,255,255,0.25)",
                  color: "#ffffff",
                  fontSize: "13px",
                  fontWeight: 600,
                  padding: "6px 14px",
                  borderRadius: "6px",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                }}
              >
                <span>View All Pre-bookings →</span>
              </button>
            </div>
          </div>

          {/* Form Content */}
          <form className="prebooking-form" onSubmit={handleBookAppointment} style={{ padding: "28px 28px" }}>
            {/* Existing patient lookup */}
            <div style={{ marginBottom: "20px", padding: "14px 16px", background: "#F4F7FA", border: "1px solid #D5DEE7", borderRadius: "10px" }}>
              <div style={{ fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "8px" }}>
                Already registered? Search by UHID, name or phone to pre-book for an existing patient
              </div>
              {existingUhid ? (
                <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", fontSize: "13px", color: "#166534" }}>
                  <span>✓ Existing patient selected: <strong>{existingUhid}</strong></span>
                  <button type="button" onClick={() => { setExistingUhid(""); }} style={{ border: "1px solid #D5DEE7", background: "#fff", borderRadius: "8px", padding: "4px 10px", cursor: "pointer", fontSize: "12px" }}>
                    Not this patient
                  </button>
                </div>
              ) : (
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  <input
                    type="text"
                    value={lookupQuery}
                    onChange={(e) => setLookupQuery(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleLookupPatient(); } }}
                    placeholder="UHID, name or phone"
                    style={{ flex: "1 1 220px", minWidth: 0, height: "38px", padding: "0 12px", borderRadius: "8px", border: "1.5px solid #cbd5e1", fontSize: "14px", boxSizing: "border-box" }}
                  />
                  <button type="button" disabled={lookupBusy || !lookupQuery.trim()} onClick={() => void handleLookupPatient()} style={{ height: "38px", padding: "0 16px", borderRadius: "8px", border: "none", background: "#1B3B5A", color: "#fff", fontWeight: 600, cursor: "pointer" }}>
                    {lookupBusy ? "Searching…" : "Search"}
                  </button>
                </div>
              )}
              {!existingUhid && lookupResults.length > 0 && (
                <div style={{ marginTop: "8px", maxHeight: "200px", overflowY: "auto", background: "#fff", border: "1px solid #D5DEE7", borderRadius: "8px" }}>
                  {lookupResults.map((pt) => (
                    <button
                      key={pt.patient_id}
                      type="button"
                      onClick={() => handlePickExistingPatient(pt)}
                      style={{ display: "flex", width: "100%", justifyContent: "space-between", gap: "10px", padding: "8px 12px", border: 0, borderBottom: "1px solid #EFF3F7", background: "transparent", cursor: "pointer", textAlign: "left", fontSize: "13px" }}
                    >
                      <span><strong>{[pt.name, pt.last_name].filter(Boolean).join(" ")}</strong> · {pt.patient_id}</span>
                      <span style={{ color: "#64748b" }}>{pt.phone || ""}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "20px" }}>
              {/* Patient Name (Mandatory) */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Patient Name <span style={{ color: "#dc2626" }}>*</span>
                </label>
                <div style={{ display: "flex", gap: "8px" }}>
                  <select
                    aria-label="Title"
                    value={title}
                    onChange={(e) => {
                      const t = e.target.value;
                      setTitle(t);
                      const g = titleOptions.find((o) => o.label === t)?.gender;
                      if (g) setGender(g);
                    }}
                    style={{ height: "40px", padding: "0 8px", borderRadius: "8px", border: "1.5px solid #cbd5e1", width: "84px", flexShrink: 0, background: "#fff" }}
                  >
                    <option value="">Title</option>
                    {titleChoices(titleOptions, title).map((t) => <option key={t.label} value={t.label}>{t.label}</option>)}
                  </select>
                  <ManageTitlesButton setNotice={setNotice} />
                  <input
                    type="text"
                    required
                    placeholder="Enter patient full name"
                    value={patientName}
                    onChange={(e) => setPatientName(e.target.value)}
                    style={{
                      flex: 1, minWidth: 0,
                      height: "40px",
                      padding: "0 12px",
                      borderRadius: "8px",
                      border: "1.5px solid #cbd5e1",
                      fontSize: "14px",
                      outline: "none",
                      boxSizing: "border-box",
                      backgroundColor: "#ffffff",
                    }}
                    onFocus={(e) => (e.target.style.borderColor = "#0284c7")}
                    onBlur={(e) => (e.target.style.borderColor = "#cbd5e1")}
                  />
                </div>
              </div>

              {/* Mobile Number with Country Code Dropdown (Mandatory) */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Mobile Number <span style={{ color: "#dc2626" }}>*</span>
                </label>
                <PhoneInput
                  countryCode={phoneCountryCode}
                  value={phone}
                  onChange={({ countryCode, value }) => {
                    setPhoneCountryCode(countryCode);
                    setPhone(value);
                  }}
                  required
                />
              </div>

              {/* Gender (Optional) */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Gender <span style={{ fontSize: "12px", color: "#64748b", fontWeight: 400 }}>(Optional)</span>
                </label>
                <select
                  value={gender}
                  onChange={(e) => setGender(e.target.value)}
                  style={{ width: "100%", height: "40px", padding: "0 12px", borderRadius: "8px", border: "1.5px solid #cbd5e1", fontSize: "14px", boxSizing: "border-box", background: "#fff" }}
                >
                  <option value="">Select gender</option>
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                  <option value="Other">Other</option>
                </select>
              </div>

              {/* Date of Birth (Optional) */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Date of Birth / DOB <span style={{ fontSize: "12px", color: "#64748b", fontWeight: 400 }}>(Optional)</span>
                </label>
                <input
                  type="date"
                  max={new Date().toISOString().split("T")[0]}
                  value={dob}
                  onChange={(e) => handleDobChange(e.target.value)}
                  style={{
                    width: "100%",
                    height: "40px",
                    padding: "0 12px",
                    borderRadius: "8px",
                    border: "1.5px solid #cbd5e1",
                    fontSize: "14px",
                    outline: "none",
                    boxSizing: "border-box",
                    backgroundColor: "#ffffff",
                  }}
                  onFocus={(e) => (e.target.style.borderColor = "#0284c7")}
                  onBlur={(e) => (e.target.style.borderColor = "#cbd5e1")}
                />
              </div>

              {/* Age (Auto-calculated from DOB or manual) */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Age <span style={{ fontSize: "12px", color: "#64748b", fontWeight: 400 }}>(Auto-calculated from DOB)</span>
                </label>
                <input
                  type="number"
                  min="0"
                  max="130"
                  placeholder="Age in years"
                  value={age}
                  onChange={(e) => setAge(e.target.value)}
                  style={{
                    width: "100%",
                    height: "40px",
                    padding: "0 12px",
                    borderRadius: "8px",
                    border: "1.5px solid #cbd5e1",
                    fontSize: "14px",
                    outline: "none",
                    boxSizing: "border-box",
                    backgroundColor: dob ? "#f8fafc" : "#ffffff",
                  }}
                  onFocus={(e) => (e.target.style.borderColor = "#0284c7")}
                  onBlur={(e) => (e.target.style.borderColor = "#cbd5e1")}
                />
              </div>

              {/* Email ID (Optional) */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Email ID <span style={{ fontSize: "12px", color: "#64748b", fontWeight: 400 }}>(Optional)</span>
                </label>
                <input
                  type="email"
                  placeholder="e.g. patient@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  style={{
                    width: "100%",
                    height: "40px",
                    padding: "0 12px",
                    borderRadius: "8px",
                    border: "1.5px solid #cbd5e1",
                    fontSize: "14px",
                    outline: "none",
                    boxSizing: "border-box",
                    backgroundColor: "#ffffff",
                  }}
                  onFocus={(e) => (e.target.style.borderColor = "#0284c7")}
                  onBlur={(e) => (e.target.style.borderColor = "#cbd5e1")}
                />
              </div>

              {/* Appointment Date (Optional) */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Appointment Date <span style={{ fontSize: "12px", color: "#64748b", fontWeight: 400 }}>(Optional)</span>
                </label>
                <input
                  type="date"
                  min={new Date().toISOString().split("T")[0]}
                  value={appointmentDate}
                  onChange={(e) => setAppointmentDate(e.target.value)}
                  style={{
                    width: "100%",
                    height: "40px",
                    padding: "0 12px",
                    borderRadius: "8px",
                    border: "1.5px solid #cbd5e1",
                    fontSize: "14px",
                    outline: "none",
                    boxSizing: "border-box",
                    backgroundColor: "#ffffff",
                  }}
                  onFocus={(e) => (e.target.style.borderColor = "#0284c7")}
                  onBlur={(e) => (e.target.style.borderColor = "#cbd5e1")}
                />
              </div>

              {/* Appointment Time & AM/PM Selector */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Appointment Time & AM/PM Selector
                </label>
                <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                  {/* Hour: type it (or use the arrow keys / suggestions) */}
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={2}
                    aria-label="Hour"
                    placeholder="HH"
                    list="prebook-hours"
                    value={timeHour}
                    onChange={(e) => setTimeHour(e.target.value.replace(/\D/g, "").slice(0, 2))}
                    onFocus={(e) => e.target.select()}
                    onBlur={() => setTimeHour(normalizeTimePart(timeHour, 1, 12))}
                    style={{ flex: 1, minWidth: 0, height: "40px", padding: "0 8px", borderRadius: "8px", border: "1.5px solid #cbd5e1", fontSize: "14px", backgroundColor: "#ffffff", textAlign: "center" }}
                  />
                  <span style={{ fontWeight: 700, color: "#64748b" }}>:</span>

                  {/* Minute: type it (or use the arrow keys / suggestions) */}
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={2}
                    aria-label="Minute"
                    placeholder="MM"
                    list="prebook-minutes"
                    value={timeMinute}
                    onChange={(e) => setTimeMinute(e.target.value.replace(/\D/g, "").slice(0, 2))}
                    onFocus={(e) => e.target.select()}
                    onBlur={() => setTimeMinute(normalizeTimePart(timeMinute, 0, 59))}
                    style={{ flex: 1, minWidth: 0, height: "40px", padding: "0 8px", borderRadius: "8px", border: "1.5px solid #cbd5e1", fontSize: "14px", backgroundColor: "#ffffff", textAlign: "center" }}
                  />
                  <datalist id="prebook-hours">
                    {["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"].map((h) => <option key={h} value={h} />)}
                  </datalist>
                  <datalist id="prebook-minutes">
                    {["00", "15", "30", "45"].map((m) => <option key={m} value={m} />)}
                  </datalist>

                  {/* Active AM/PM Toggle */}
                  <div
                    style={{
                      display: "flex",
                      background: "#f1f5f9",
                      borderRadius: "8px",
                      border: "1.5px solid #cbd5e1",
                      overflow: "hidden",
                      height: "40px",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setTimePeriod("AM")}
                      style={{
                        padding: "0 14px",
                        border: "none",
                        fontSize: "12.5px",
                        fontWeight: 700,
                        cursor: "pointer",
                        background: timePeriod === "AM" ? "#102a43" : "transparent",
                        color: timePeriod === "AM" ? "#ffffff" : "#475569",
                        transition: "all 0.15s ease",
                      }}
                    >
                      AM
                    </button>
                    <button
                      type="button"
                      onClick={() => setTimePeriod("PM")}
                      style={{
                        padding: "0 14px",
                        border: "none",
                        fontSize: "12.5px",
                        fontWeight: 700,
                        cursor: "pointer",
                        background: timePeriod === "PM" ? "#102a43" : "transparent",
                        color: timePeriod === "PM" ? "#ffffff" : "#475569",
                        transition: "all 0.15s ease",
                      }}
                    >
                      PM
                    </button>
                  </div>
                </div>
              </div>

              {/* Department (Optional) */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Department <span style={{ fontSize: "12px", color: "#64748b", fontWeight: 400 }}>(Optional)</span>
                </label>
                <select
                  value={department}
                  onChange={(e) => {
                    setDepartment(e.target.value);
                    setDoctorName("");
                  }}
                  style={{
                    width: "100%",
                    height: "40px",
                    padding: "0 12px",
                    borderRadius: "8px",
                    border: "1.5px solid #cbd5e1",
                    fontSize: "14px",
                    backgroundColor: "#ffffff",
                    cursor: "pointer",
                  }}
                >
                  <option value="">Select Department (All)</option>
                  {departments.map((dept) => (
                    <option key={dept} value={dept}>
                      {dept}
                    </option>
                  ))}
                </select>
              </div>

              {/* Doctor Name (Optional) */}
              <div>
                <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                  Doctor Name <span style={{ fontSize: "12px", color: "#64748b", fontWeight: 400 }}>(Optional)</span>
                </label>
                <select
                  value={doctorName}
                  onChange={(e) => setDoctorName(e.target.value)}
                  style={{
                    width: "100%",
                    height: "40px",
                    padding: "0 12px",
                    borderRadius: "8px",
                    border: "1.5px solid #cbd5e1",
                    fontSize: "14px",
                    backgroundColor: "#ffffff",
                    cursor: "pointer",
                  }}
                >
                  <option value="">Select Doctor (Any Available)</option>
                  {filteredDoctors.map((doc) => {
                    const unavailable = isDoctorUnavailable(doc);
                    return (
                      <option key={doc.doctor_name} value={doc.doctor_name} disabled={unavailable}>
                        Dr. {doc.doctor_name} ({doc.department || "General"}){unavailable ? ` — Unavailable (${doc.status === "full" ? "Full" : doc.status})` : ""}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            {/* Reason / Chief Complaint */}
            <div style={{ marginTop: "20px" }}>
              <label style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
                Reason / Chief Complaint <span style={{ fontSize: "12px", color: "#64748b", fontWeight: 400 }}>(Optional)</span>
              </label>
              <textarea
                rows={3}
                placeholder="Brief reason for appointment, symptoms or clinical complaints..."
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                style={{
                  width: "100%",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  border: "1.5px solid #cbd5e1",
                  fontSize: "14px",
                  outline: "none",
                  boxSizing: "border-box",
                  fontFamily: "inherit",
                  resize: "vertical",
                }}
                onFocus={(e) => (e.target.style.borderColor = "#0284c7")}
                onBlur={(e) => (e.target.style.borderColor = "#cbd5e1")}
              />
            </div>

            {/* Form Actions */}
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                flexWrap: "wrap",
                gap: "12px",
                marginTop: "28px",
                paddingTop: "20px",
                borderTop: "1px solid #e2e8f0",
              }}
            >
              <button
                type="button"
                onClick={handleResetForm}
                disabled={isSubmitting}
                style={{
                  padding: "10px 20px",
                  borderRadius: "8px",
                  border: "1px solid #cbd5e1",
                  background: "#ffffff",
                  color: "#475569",
                  fontSize: "14px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Clear Form
              </button>

              <button
                type="submit"
                disabled={isSubmitting}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "10px 24px",
                  borderRadius: "8px",
                  border: "none",
                  background: isSubmitting ? "#64748b" : "linear-gradient(135deg, #102a43 0%, #0284c7 100%)",
                  color: "#ffffff",
                  fontSize: "14px",
                  fontWeight: 700,
                  cursor: isSubmitting ? "not-allowed" : "pointer",
                  boxShadow: "0 4px 12px rgba(2, 132, 199, 0.25)",
                }}
              >
                <span>{isSubmitting ? "Booking..." : "Book Appointment"}</span>
                <span>✓</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: LIST OF PRE-BOOKED PATIENTS & CALENDAR VIEW */}
      {/* ========================================================================= */}
      {activeTab === "list" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
          {/* Quick Metrics Bar */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: "16px",
            }}
          >
            <div
              className="prebooking-kpi-card prebooking-kpi-card--primary"
              onClick={() => setStatusFilter("all")}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setStatusFilter("all"); }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "8px" }}>
                <div>
                  <div style={{ fontSize: "11px", color: "#434C56", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                    Total Pre-bookings
                  </div>
                  <div style={{ fontSize: "34px", fontWeight: 700, color: "#181C1C", marginTop: "4px", fontFamily: "var(--font-heading)", lineHeight: 1.15 }}>
                    {statsSummary.total}
                  </div>
                </div>
                <div className="prebooking-kpi-icon" style={{ background: "#E2EBF3", color: "#0F1D2E" }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="18" rx="2" />
                    <line x1="16" y1="2" x2="16" y2="6" />
                    <line x1="8" y1="2" x2="8" y2="6" />
                    <line x1="3" y1="10" x2="21" y2="10" />
                  </svg>
                </div>
              </div>
              <div style={{ fontSize: "12px", color: "#434C56" }}>All scheduled pre-registrations</div>
            </div>

            <div
              className="prebooking-kpi-card prebooking-kpi-card--success"
              onClick={() => setStatusFilter("Confirmed")}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setStatusFilter("Confirmed"); }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "8px" }}>
                <div>
                  <div style={{ fontSize: "11px", color: "#15803D", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                    Active Confirmed
                  </div>
                  <div style={{ fontSize: "34px", fontWeight: 700, color: "#15803D", marginTop: "4px", fontFamily: "var(--font-heading)", lineHeight: 1.15 }}>
                    {statsSummary.confirmed}
                  </div>
                </div>
                <div className="prebooking-kpi-icon" style={{ background: "#DCFCE7", color: "#14532D" }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" />
                    <path d="M9 12l2 2 4-4" />
                  </svg>
                </div>
              </div>
              <div style={{ fontSize: "12px", color: "#434C56" }}>Awaiting check-in arrival</div>
            </div>

            <div
              className="prebooking-kpi-card prebooking-kpi-card--secondary"
              onClick={() => setStatusFilter("Registered")}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setStatusFilter("Registered"); }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "8px" }}>
                <div>
                  <div style={{ fontSize: "11px", color: "#1E4E79", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                    Converted to UHID
                  </div>
                  <div style={{ fontSize: "34px", fontWeight: 700, color: "#1E4E79", marginTop: "4px", fontFamily: "var(--font-heading)", lineHeight: 1.15 }}>
                    {statsSummary.registered}
                  </div>
                </div>
                <div className="prebooking-kpi-icon" style={{ background: "#E8F0F8", color: "#143554" }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                    <circle cx="8.5" cy="7" r="4" />
                    <polyline points="17 11 19 13 23 9" />
                  </svg>
                </div>
              </div>
              <div style={{ fontSize: "12px", color: "#434C56" }}>Registered into OP workflow</div>
            </div>

            <div
              className="prebooking-kpi-card prebooking-kpi-card--neutral"
              onClick={() => setStatusFilter("Cancelled")}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setStatusFilter("Cancelled"); }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "8px" }}>
                <div>
                  <div style={{ fontSize: "11px", color: "#434C56", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                    Cancelled / No-show
                  </div>
                  <div style={{ fontSize: "34px", fontWeight: 700, color: "#434C56", marginTop: "4px", fontFamily: "var(--font-heading)", lineHeight: 1.15 }}>
                    {statsSummary.cancelled}
                  </div>
                </div>
                <div className="prebooking-kpi-icon" style={{ background: "#E8EDF2", color: "#434C56" }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="18" rx="2" />
                    <line x1="16" y1="2" x2="16" y2="6" />
                    <line x1="8" y1="2" x2="8" y2="6" />
                    <line x1="3" y1="10" x2="21" y2="10" />
                    <line x1="10" y1="14" x2="14" y2="18" />
                    <line x1="14" y1="14" x2="10" y2="18" />
                  </svg>
                </div>
              </div>
              <div style={{ fontSize: "12px", color: "#434C56" }}>Closed or missed slots</div>
            </div>
          </div>

          {/* Main Dual Grid: Calendar on Left/Top + Table on Right/Bottom */}
          <div
            className="prebooking-main-grid"
          >
            {/* Calendar Widget */}
            <div
              className="prebooking-calendar-card"
              style={{
                background: "#ffffff",
                borderRadius: "14px",
                border: "1px solid #e2e8f0",
                boxShadow: "0 4px 16px rgba(16, 42, 67, 0.05)",
                padding: "14px",
                minWidth: 0,
              }}
            >
              {/* Calendar Header with Navigation */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}>
                <div>
                  <h3 style={{ fontSize: "14px", fontWeight: 700, margin: 0, color: "#102a43" }}>
                    {monthNames[calendarMonthIndex]} {calendarYear}
                  </h3>
                  <div style={{ fontSize: "11.5px", color: "#64748b", marginTop: "2px" }}>
                    Inspect scheduled appointments
                  </div>
                </div>

                <div style={{ display: "flex", gap: "6px" }}>
                  <button
                    type="button"
                    onClick={handlePrevMonth}
                    style={{
                      width: "26px",
                      height: "26px",
                      borderRadius: "6px",
                      border: "1px solid #cbd5e1",
                      background: "#ffffff",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: "14px",
                      fontWeight: 700,
                      color: "#475569",
                    }}
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    onClick={handleTodayMonth}
                    style={{
                      padding: "0 10px",
                      height: "26px",
                      borderRadius: "6px",
                      border: "1px solid #cbd5e1",
                      background: "#ffffff",
                      cursor: "pointer",
                      fontSize: "12px",
                      fontWeight: 600,
                      color: "#102a43",
                    }}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={handleNextMonth}
                    style={{
                      width: "26px",
                      height: "26px",
                      borderRadius: "6px",
                      border: "1px solid #cbd5e1",
                      background: "#ffffff",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: "14px",
                      fontWeight: 700,
                      color: "#475569",
                    }}
                  >
                    ›
                  </button>
                </div>
              </div>

              {/* Day of Week Headers */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(7, 1fr)",
                  textAlign: "center",
                  fontSize: "10.5px",
                  fontWeight: 700,
                  color: "#64748b",
                  marginBottom: "4px",
                }}
              >
                {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((day) => (
                  <div key={day} style={{ padding: "2px 0" }}>
                    {day}
                  </div>
                ))}
              </div>

              {/* Days Grid */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(7, 1fr)",
                  gap: "3px",
                }}
              >
                {calendarDays.map((cell) => {
                  const isSelected = selectedCalendarDate === cell.dateStr;
                  const hasBookings = cell.count > 0;

                  return (
                    <button
                      key={cell.dateStr}
                      type="button"
                      onClick={() => {
                        // Toggle selected date filter
                        if (selectedCalendarDate === cell.dateStr) {
                          setSelectedCalendarDate(null);
                        } else {
                          setSelectedCalendarDate(cell.dateStr);
                        }
                      }}
                      style={{
                        height: "34px",
                        borderRadius: "8px",
                        border: isSelected ? "2px solid #1B3B5A" : "1px solid rgba(213, 222, 231, 0.7)",
                        background: isSelected
                          ? "#1B3B5A"
                          : cell.isToday
                          ? "#E2EBF3"
                          : cell.isCurrentMonth
                          ? "#FFFFFF"
                          : "#EFF3F7",
                        color: isSelected
                          ? "#FFFFFF"
                          : cell.isToday
                          ? "#1B3B5A"
                          : cell.isCurrentMonth
                          ? "#181C1C"
                          : "#6B7682",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: "1px",
                        position: "relative",
                        transition: "all 0.1s ease",
                      }}
                    >
                      <span style={{ fontSize: "12px", fontWeight: isSelected || cell.isToday ? 700 : 500 }}>
                        {cell.dayNum}
                      </span>
                      {hasBookings && (
                        <span
                          style={{
                            fontSize: "8.5px",
                            fontWeight: 800,
                            padding: "0 4px",
                            borderRadius: "8px",
                            marginTop: "1px",
                            background: isSelected ? "#0284c7" : "#0d9488",
                            color: "#ffffff",
                          }}
                        >
                          {cell.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Selected Date Indicator & Clear */}
              <div
                style={{
                  marginTop: "16px",
                  paddingTop: "12px",
                  borderTop: "1px solid #f1f5f9",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <div style={{ fontSize: "12.5px", color: "#475569" }}>
                  {selectedCalendarDate ? (
                    <span>
                      Filtered: <strong>{selectedCalendarDate}</strong>
                    </span>
                  ) : (
                    <span>Viewing all scheduled dates</span>
                  )}
                </div>

                {selectedCalendarDate && (
                  <button
                    type="button"
                    onClick={() => setSelectedCalendarDate(null)}
                    style={{
                      background: "none",
                      border: "none",
                      color: "#0284c7",
                      fontSize: "12px",
                      fontWeight: 600,
                      cursor: "pointer",
                      padding: "2px 6px",
                    }}
                  >
                    Clear Filter
                  </button>
                )}
              </div>
            </div>

            {/* Table of Pre-booked Patients */}
            <div
              style={{
                background: "#ffffff",
                borderRadius: "14px",
                border: "1px solid #e2e8f0",
                boxShadow: "0 4px 16px rgba(16, 42, 67, 0.05)",
                overflow: "hidden",
              }}
            >
              {/* Filter Controls Bar */}
              <div
                style={{
                  padding: "16px 20px",
                  borderBottom: "1px solid #e2e8f0",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "12px",
                }}
              >
                {/* Search Bar */}
                <div style={{ position: "relative", minWidth: 0, flex: "1 1 220px" }}>
                  <input
                    type="text"
                    className="search-input-with-icon"
                    placeholder="Search by patient name, mobile, doctor or reason..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    style={{
                      width: "100%",
                      height: "38px",
                      padding: "0 12px 0 34px",
                      borderRadius: "8px",
                      border: "1.5px solid #cbd5e1",
                      fontSize: "13.5px",
                      outline: "none",
                      boxSizing: "border-box",
                    }}
                  />
                  <span
                    style={{
                      position: "absolute",
                      left: "11px",
                      top: "50%",
                      transform: "translateY(-50%)",
                      color: "#94a3b8",
                      fontSize: "14px",
                    }}
                  >
                    🔍
                  </span>
                </div>

                {/* Status Filter */}
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <label style={{ fontSize: "12.5px", fontWeight: 600, color: "#64748b" }}>Status:</label>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    style={{
                      height: "38px",
                      padding: "0 10px",
                      borderRadius: "8px",
                      border: "1.5px solid #cbd5e1",
                      fontSize: "13px",
                      backgroundColor: "#ffffff",
                      cursor: "pointer",
                      fontWeight: 600,
                      color: "#1e293b",
                    }}
                  >
                    <option value="all">All Statuses</option>
                    <option value="Confirmed">Confirmed</option>
                    <option value="Registered">Registered (UHID)</option>
                    <option value="Cancelled">Cancelled</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => void loadPreBookings()}
                    style={{
                      height: "38px",
                      padding: "0 12px",
                      borderRadius: "8px",
                      border: "1px solid #cbd5e1",
                      background: "#f8fafc",
                      color: "#475569",
                      fontSize: "13px",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                    title="Refresh List"
                  >
                    🔄
                  </button>
                </div>
              </div>

              {/* Pre-booked Patients Table */}
              <div style={{ overflow: "auto", maxHeight: "calc(100vh - 340px)", minHeight: "320px" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "13.5px" }}>
                  <thead style={{ position: "sticky", top: 0, zIndex: 2, background: "#f8fafc" }}>
                    <tr style={{ background: "#f8fafc", borderBottom: "1.5px solid #e2e8f0" }}>
                      <th style={{ padding: "12px 16px", color: "#475569", fontWeight: 700 }}>Patient Name</th>
                      <th style={{ padding: "12px 16px", color: "#475569", fontWeight: 700 }}>Mobile Number</th>
                      <th style={{ padding: "12px 16px", color: "#475569", fontWeight: 700 }}>Appointment Date</th>
                      <th style={{ padding: "12px 16px", color: "#475569", fontWeight: 700 }}>Time</th>
                      <th style={{ padding: "12px 16px", color: "#475569", fontWeight: 700 }}>Reason & Doctor</th>
                      <th style={{ padding: "12px 16px", color: "#475569", fontWeight: 700 }}>Status</th>
                      <th style={{ padding: "12px 16px", color: "#475569", fontWeight: 700, textAlign: "right" }}>
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {loadingList ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: "center", padding: "40px", color: "#64748b" }}>
                          Loading pre-booked appointments...
                        </td>
                      </tr>
                    ) : preBookings.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: "center", padding: "48px 20px" }}>
                          <div style={{ fontSize: "36px", marginBottom: "8px" }}>📅</div>
                          <div style={{ fontSize: "15px", fontWeight: 600, color: "#334155" }}>
                            No pre-booked appointments found
                          </div>
                          <p style={{ margin: "4px 0 16px", fontSize: "13px", color: "#64748b" }}>
                            {selectedCalendarDate
                              ? `No appointments scheduled for ${selectedCalendarDate}.`
                              : "Get started by adding a pre-booking in the booking tab."}
                          </p>
                          <button
                            type="button"
                            onClick={() => setActiveTab("book")}
                            style={{
                              padding: "8px 16px",
                              borderRadius: "8px",
                              border: "none",
                              background: "#102a43",
                              color: "#ffffff",
                              fontSize: "13px",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            + Book a New Pre-Appointment
                          </button>
                        </td>
                      </tr>
                    ) : (
                      preBookings.map((item) => {
                        const isRegistered = (item.status || "").toLowerCase() === "registered";
                        const isCancelled = (item.status || "").toLowerCase() === "cancelled";

                        return (
                          <tr
                            key={item.id}
                            style={{
                              borderBottom: "1px solid #f1f5f9",
                              background: isCancelled ? "#fafafa" : "#ffffff",
                              transition: "background 0.1s ease",
                            }}
                          >
                            {/* Patient Name */}
                            <td style={{ padding: "12px 16px" }}>
                              <div style={{ fontWeight: 600, color: "#102a43" }}>{item.patient_name}</div>
                              <div style={{ fontSize: "12px", color: "#64748b", marginTop: "2px" }}>
                                {item.age ? `Age: ${item.age}` : ""}
                                {item.age && item.email ? " • " : ""}
                                {item.email || ""}
                              </div>
                            </td>

                            {/* Mobile Number */}
                            <td style={{ padding: "12px 16px", whiteSpace: "nowrap" }}>
                              <span style={{ fontWeight: 500 }}>
                                {formatPhone(item.phone_country_code, item.phone)}
                              </span>
                            </td>

                            {/* Appointment Date */}
                            <td style={{ padding: "12px 16px", whiteSpace: "nowrap" }}>
                              {item.appointment_date ? (
                                <span style={{ fontWeight: 600, color: "#334155" }}>{item.appointment_date}</span>
                              ) : (
                                <span style={{ color: "#94a3b8" }}>—</span>
                              )}
                            </td>

                            {/* Appointment Time */}
                            <td style={{ padding: "12px 16px", whiteSpace: "nowrap" }}>
                              {item.appointment_time ? (
                                <span
                                  style={{
                                    display: "inline-block",
                                    padding: "2px 8px",
                                    borderRadius: "6px",
                                    background: "#f1f5f9",
                                    fontWeight: 600,
                                    fontSize: "12px",
                                    color: "#334155",
                                  }}
                                >
                                  {item.appointment_time}
                                </span>
                              ) : (
                                <span style={{ color: "#94a3b8" }}>—</span>
                              )}
                            </td>

                            {/* Reason & Doctor */}
                            <td style={{ padding: "12px 16px" }}>
                              <div style={{ color: "#334155", fontWeight: 500 }}>{item.reason || "General Consultation"}</div>
                              {(item.doctor_name || item.department) && (
                                <div style={{ fontSize: "12px", color: "#0284c7", marginTop: "2px" }}>
                                  {item.doctor_name ? `Dr. ${item.doctor_name}` : ""}
                                  {item.doctor_name && item.department ? ` (${item.department})` : item.department || ""}
                                </div>
                              )}
                            </td>

                            {/* Status */}
                            <td style={{ padding: "12px 16px", whiteSpace: "nowrap" }}>
                              {isRegistered ? (
                                <span
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "4px",
                                    padding: "3px 9px",
                                    borderRadius: "9999px",
                                    background: "#E2EBF3",
                                    color: "#0F1D2E",
                                    fontWeight: 700,
                                    fontSize: "11px",
                                  }}
                                >
                                  <span>✓ Registered</span>
                                  {item.patient_id && (
                                    <span style={{ fontSize: "10.5px", fontWeight: 600 }}>({item.patient_id})</span>
                                  )}
                                </span>
                              ) : isCancelled ? (
                                <span
                                  style={{
                                    display: "inline-block",
                                    padding: "3px 9px",
                                    borderRadius: "9999px",
                                    background: "#E8EDF2",
                                    color: "#434C56",
                                    fontWeight: 600,
                                    fontSize: "11px",
                                  }}
                                >
                                  Cancelled
                                </span>
                              ) : (
                                <span
                                  style={{
                                    display: "inline-block",
                                    padding: "3px 9px",
                                    borderRadius: "9999px",
                                    background: "#DCFCE7",
                                    color: "#14532D",
                                    fontWeight: 700,
                                    fontSize: "11px",
                                  }}
                                >
                                  Confirmed
                                </span>
                              )}
                            </td>

                            {/* Actions */}
                            <td style={{ padding: "12px 16px", textAlign: "right", whiteSpace: "nowrap" }}>
                              <div style={{ display: "inline-flex", gap: "8px", alignItems: "center" }}>
                                {/* WhatsApp Follow-up Button */}
                                <button
                                  type="button"
                                  onClick={() => handleOpenWhatsAppModal(item)}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "5px",
                                    padding: "6px 12px",
                                    borderRadius: "10px",
                                    border: "1px solid #D5DEE7",
                                    background: "#FFFFFF",
                                    color: "#181C1C",
                                    fontSize: "12px",
                                    fontWeight: 600,
                                    cursor: "pointer",
                                  }}
                                  title="Send WhatsApp Follow-up reminder"
                                >
                                  <span>📱</span>
                                  <span>Follow-up</span>
                                </button>

                                {/* Create Patient (new) / Schedule (already registered) -> Patient Registration */}
                                {!isRegistered && !isCancelled && (
                                  <button
                                    type="button"
                                    onClick={() => handleCreatePatient(item)}
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "5px",
                                      padding: "6px 12px",
                                      borderRadius: "10px",
                                      border: "none",
                                      background: "#1B3B5A",
                                      color: "#FFFFFF",
                                      fontSize: "12px",
                                      fontWeight: 600,
                                      cursor: "pointer",
                                    }}
                                    title={item.patient_id ? "Open Patient Registration to schedule this appointment" : "Auto-fill into official Patient Registration"}
                                  >
                                    <span>{item.patient_id ? "Schedule →" : "Create Patient →"}</span>
                                  </button>
                                )}

                                {/* Reschedule Button */}
                                {!isRegistered && !isCancelled && (
                                  <button
                                    type="button"
                                    onClick={() => openReschedule(item)}
                                    style={{
                                      padding: "6px 12px",
                                      borderRadius: "10px",
                                      border: "1px solid #cbd5e1",
                                      background: "#ffffff",
                                      color: "#1B3B5A",
                                      fontSize: "12px",
                                      fontWeight: 600,
                                      cursor: "pointer",
                                    }}
                                    title="Reschedule Pre-booking"
                                  >
                                    🗓 Reschedule
                                  </button>
                                )}

                                {/* Cancel Button */}
                                {!isRegistered && !isCancelled && (
                                  <button
                                    type="button"
                                    onClick={() => handleCancelBooking(item.id)}
                                    style={{
                                      padding: "6px 8px",
                                      borderRadius: "6px",
                                      border: "1px solid #e2e8f0",
                                      background: "#ffffff",
                                      color: "#94a3b8",
                                      fontSize: "12px",
                                      cursor: "pointer",
                                    }}
                                    title="Cancel Pre-booking"
                                  >
                                    ✕
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* RESCHEDULE MODAL */}
      {rescheduleItem && (
        <Modal
          open={!!rescheduleItem}
          onClose={() => setRescheduleItem(null)}
          title={`🗓 Reschedule: ${rescheduleItem.patient_name}`}
        >
          <div style={{ padding: "4px 0" }}>
            <div style={{ background: "#f8fafc", padding: "10px 14px", borderRadius: "8px", border: "1px solid #e2e8f0", marginBottom: "16px", fontSize: "13px", color: "#64748b" }}>
              <strong>Current:</strong> {rescheduleItem.appointment_date || "—"} at {rescheduleItem.appointment_time || "—"}
              {rescheduleItem.doctor_name ? ` · Dr. ${rescheduleItem.doctor_name}` : ""}
            </div>
            <label style={{ display: "block", fontSize: "12.5px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>New Date</label>
            <input
              type="date"
              value={rescheduleDate}
              min={new Date().toISOString().split("T")[0]}
              onChange={(e) => setRescheduleDate(e.target.value)}
              style={{ width: "100%", padding: "9px", borderRadius: "8px", border: "1.5px solid #cbd5e1", fontSize: "13px", boxSizing: "border-box", marginBottom: "14px" }}
            />
            <label style={{ display: "block", fontSize: "12.5px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>New Time</label>
            <div style={{ display: "flex", gap: "8px" }}>
              <select value={rescheduleHour} onChange={(e) => setRescheduleHour(e.target.value)} style={{ flex: 1, padding: "9px", borderRadius: "8px", border: "1.5px solid #cbd5e1", fontSize: "13px" }}>
                {Array.from({ length: 12 }, (_, i) => String(i + 1)).map((h) => (<option key={h} value={h}>{h}</option>))}
              </select>
              <select value={rescheduleMinute} onChange={(e) => setRescheduleMinute(e.target.value)} style={{ flex: 1, padding: "9px", borderRadius: "8px", border: "1.5px solid #cbd5e1", fontSize: "13px" }}>
                {["00", "15", "30", "45"].map((m) => (<option key={m} value={m}>{m}</option>))}
              </select>
              <select value={reschedulePeriod} onChange={(e) => setReschedulePeriod(e.target.value as "AM" | "PM")} style={{ flex: 1, padding: "9px", borderRadius: "8px", border: "1.5px solid #cbd5e1", fontSize: "13px" }}>
                <option value="AM">AM</option>
                <option value="PM">PM</option>
              </select>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", flexWrap: "wrap", gap: "10px", marginTop: "20px" }}>
              <button type="button" onClick={() => setRescheduleItem(null)} style={{ padding: "8px 16px", borderRadius: "6px", border: "1px solid #cbd5e1", background: "#ffffff", color: "#475569", fontSize: "13px", fontWeight: 600, cursor: "pointer" }}>
                Close
              </button>
              <button type="button" disabled={rescheduleSaving} onClick={handleReschedule} style={{ padding: "8px 18px", borderRadius: "6px", border: "none", background: "#1B3B5A", color: "#ffffff", fontSize: "13px", fontWeight: 700, cursor: "pointer" }}>
                {rescheduleSaving ? "Saving…" : "Confirm Reschedule"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ========================================================================= */}
      {/* WHATSAPP FOLLOW-UP MODAL */}
      {/* ========================================================================= */}
      {whatsAppModalOpen && selectedFollowUpItem && (
        <Modal
          open={whatsAppModalOpen}
          onClose={() => setWhatsAppModalOpen(false)}
          title={`📱 WhatsApp Follow-up: ${selectedFollowUpItem.patient_name}`}
        >
          <div style={{ padding: "4px 0" }}>
            <p style={{ margin: "0 0 12px", fontSize: "13px", color: "#64748b" }}>
              Send an instant appointment confirmation and reminder directly to the patient's WhatsApp:
            </p>

            <div
              style={{
                background: "#f8fafc",
                padding: "12px 14px",
                borderRadius: "8px",
                border: "1px solid #e2e8f0",
                marginBottom: "16px",
                fontSize: "13px",
              }}
            >
              <div>
                <strong>Recipient:</strong> {selectedFollowUpItem.patient_name} (
                {formatPhone(selectedFollowUpItem.phone_country_code, selectedFollowUpItem.phone)})
              </div>
              <div style={{ marginTop: "4px", color: "#64748b" }}>
                <strong>Scheduled:</strong> {selectedFollowUpItem.appointment_date || "—"} at{" "}
                {selectedFollowUpItem.appointment_time || "—"}
              </div>
            </div>

            <label style={{ display: "block", fontSize: "12.5px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
              Message Content (Editable):
            </label>
            <textarea
              rows={9}
              value={customWhatsAppMsg}
              onChange={(e) => setCustomWhatsAppMsg(e.target.value)}
              style={{
                width: "100%",
                padding: "10px",
                borderRadius: "8px",
                border: "1.5px solid #cbd5e1",
                fontSize: "13px",
                fontFamily: "inherit",
                resize: "vertical",
                boxSizing: "border-box",
                lineHeight: "1.5",
              }}
            />

            <div style={{ display: "flex", justifyContent: "flex-end", flexWrap: "wrap", gap: "10px", marginTop: "20px" }}>
              <button
                type="button"
                onClick={() => setWhatsAppModalOpen(false)}
                style={{
                  padding: "8px 16px",
                  borderRadius: "6px",
                  border: "1px solid #cbd5e1",
                  background: "#ffffff",
                  color: "#475569",
                  fontSize: "13px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSendWhatsApp}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "8px 18px",
                  borderRadius: "6px",
                  border: "none",
                  background: "#16a34a",
                  color: "#ffffff",
                  fontSize: "13px",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                <span>Open in WhatsApp</span>
                <span>↗</span>
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
