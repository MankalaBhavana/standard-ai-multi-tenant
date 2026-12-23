import React, { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { apiFetch, reportError } from "../../lib/api";
import type { Notice } from "../../types";
import { Button, Modal } from "../../components/ui";
import { printViaIframe } from "../../lib/printViaIframe";
import { buildPrintDocumentHtml } from "../../lib/printTemplates";
import "./billingTheme.css";
import DoctorSalaryCard, { type SalaryEntry } from "./DoctorSalaryCard";

type Props = {
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  onNavigate?: (pageId: string) => void;
};

const fmt = (n: number) =>
  Number(n || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });

export default function DoctorPayoutsPage({ setNotice, onNavigate }: Props) {
  const [periodMonth, setPeriodMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [department, setDepartment] = useState("All departments");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [summary, setSummary] = useState({ fees_collected: 0, salary_paid: 0 });
  const [salaryHistory, setSalaryHistory] = useState<SalaryEntry[]>([]);
  const [statements, setStatements] = useState<any[]>([]);
  // Every department in the department list, plus those doctors are scheduled under (from the server).
  const [departmentOptions, setDepartmentOptions] = useState<string[]>([]);

  const [selectedStatement, setSelectedStatement] = useState<any>(null);

  const loadDoctorStatements = async () => {
    setLoading(true);
    setError(null);
    try {
      const deptParam = department && department !== "All departments" ? `&department=${encodeURIComponent(department)}` : "";
      const qParam = searchQuery.trim() ? `&q=${encodeURIComponent(searchQuery.trim())}` : "";
      const res = await apiFetch(`/api/billing/doctor-payouts/summary?month=${periodMonth}${deptParam}${qParam}`);
      const list: any[] = res?.statements || [];
      setDepartmentOptions(res?.departments || []);
      setSummary(res?.summary || { fees_collected: 0, salary_paid: 0 });
      setSalaryHistory(res?.salary_history || []);
      setStatements(list);
      // Keep the same doctor selected across refreshes; otherwise the first doctor.
      setSelectedStatement((current: any) =>
        (current && list.find((x) => x.doctor_name === current.doctor_name)) ||
        list[0] ||
        null
      );
    } catch (err: any) {
      reportError(setNotice, err);
      setError(err.message || "Failed to load doctor statements.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDoctorStatements();
  }, [periodMonth, department]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadDoctorStatements();
  };

  const handleSelectStatement = (stmt: any) => {
    setSelectedStatement(stmt);
  };

  const monthLabel = (ym: string) => {
    const d = new Date(`${ym}-01T00:00:00`);
    return Number.isNaN(d.getTime()) ? ym : d.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  };
  const periodLabel = monthLabel(periodMonth);
  const printStatementSummary = () => {
    const html = buildPrintDocumentHtml({
      title: `Doctor Fees & Salary Summary`,
      subtitleLines: [
        `HospAI · Medical Finance Department`,
        `Period: ${periodLabel} · Generated: ${new Date().toLocaleDateString("en-IN")}`,
      ],
      meta: [
        { label: "Consultation Fees Collected", value: `₹${fmt(summary.fees_collected)}` },
        { label: "Salary Paid", value: `₹${fmt(summary.salary_paid)}` },
      ],
      columns: ["Doctor Name", "Department", "Completed Consultations", "Fees Collected (₹)", "Salary Paid (₹)"],
      rows: statements.map((s) => [
        s.doctor_name,
        s.department,
        String(s.consultations || 0),
        `₹${fmt(s.fees_collected)}`,
        `₹${fmt(s.salary_paid)}`,
      ]),
    });
    printViaIframe(html);
  };

  const stmt = selectedStatement;

  return (
    <div className="billing-page-wrapper">
      {/* 1. Breadcrumbs */}
      <div className="billing-breadcrumbs">
        <span className="breadcrumb-link" onClick={() => onNavigate?.("dashboard")}>
          HospAI
        </span>
        <span className="separator">/</span>
        <span className="breadcrumb-link" onClick={() => onNavigate?.("billing-overview")}>
          Billing
        </span>
        <span className="separator">/</span>
        <span className="current">Doctor Payouts</span>
      </div>

      {/* 2. Top Header Bar */}
      <div className="billing-header-row">
        <div className="billing-title-block">
          <h1>Doctor Payouts</h1>
          <p>Consultation fees collected from each doctor's patients, and salary paid by the hospital.</p>
        </div>
      </div>

      {/* 3. Top Toolbar / Filters Row */}
      <form onSubmit={handleSearchSubmit} className="billing-search-row" style={{ alignItems: "center" }}>
        {/* Month Dropdown */}
        <div className="billing-date-dropdown">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#64748b" strokeWidth="2">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
          <input
            type="month"
            value={periodMonth}
            onChange={(e) => setPeriodMonth(e.target.value)}
          />
          <span style={{ color: "#94a3b8", fontSize: "0.75rem" }}>▾</span>
        </div>

        {/* Department Dropdown */}
        <select
          value={department}
          onChange={(e) => setDepartment(e.target.value)}
          className="billing-filter-select"
        >
          <option value="All departments">All departments</option>
          {departmentOptions.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>

        {/* Doctor Search Box */}
        <div className="billing-search-input-box" style={{ flex: 1 }}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#94a3b8" strokeWidth="2">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="text"
            placeholder="Search doctor by name or staff ID"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {/* Print Statement Button */}
        <button type="button" className="billing-btn-outline" onClick={printStatementSummary}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2">
            <polyline points="6 9 6 2 18 2 18 9" />
            <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
            <rect x="6" y="14" width="12" height="8" />
          </svg>
          Print statement
        </button>
      </form>

      <div className="billing-kpi-grid-4">
        <div className="billing-kpi-card">
          <div className="billing-kpi-info">
            <span className="billing-kpi-label">Consultation fees collected</span>
            <span className="billing-kpi-value">₹{fmt(summary.fees_collected)}</span>
          </div>
        </div>
        <div className="billing-kpi-card">
          <div className="billing-kpi-info">
            <span className="billing-kpi-label">Salary paid</span>
            <span className="billing-kpi-value">₹{fmt(summary.salary_paid)}</span>
          </div>
        </div>
      </div>

      {/* 5. Main Two-Column Layout */}
      <div className="billing-two-col-layout">
        {/* Left Column: Doctor Statements Table */}
        <div className="billing-left-col">
          <div className="billing-card">
            <div className="billing-card-header">
              <h2 className="billing-card-title">Doctors</h2>
            </div>

            <div className="billing-table-responsive">
              <table className="billing-table">
                <thead>
                  <tr>
                    <th>Doctor</th>
                    <th>Completed consultations</th>
                    <th>Fees collected</th>
                    <th>Salary paid</th>
                  </tr>
                </thead>
                <tbody>
                  {statements.length === 0 && (
                    <tr>
                      <td colSpan={4} style={{ textAlign: "center", padding: "1.5rem", color: "#64748b" }}>
                        {loading ? "Loading doctors…" : "No doctors found for this selection. Doctors appear here once they are added in Doctor Scheduling."}
                      </td>
                    </tr>
                  )}
                  {statements.map((s) => {
                    const isSelected = stmt?.doctor_name === s.doctor_name;
                    return (
                      <tr
                        key={s.doctor_name}
                        className={isSelected ? "selected" : ""}
                        onClick={() => handleSelectStatement(s)}
                        style={{ cursor: "pointer" }}
                      >
                        <td>
                          <div style={{ fontWeight: 600, color: "#0f172a" }}>{s.doctor_name}</div>
                          <div style={{ fontSize: "0.75rem", color: "#64748b" }}>
                            {s.department || "No department"}
                          </div>
                        </td>
                        <td>{s.consultations || 0}</td>
                        <td style={{ fontWeight: 700 }}>₹{fmt(s.fees_collected)}</td>
                        <td style={{ fontWeight: 700 }}>₹{fmt(s.salary_paid)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right Column: Selected Statement Form */}
        <div className="billing-right-col">
          {stmt && (
            <DoctorSalaryCard
              doctorName={stmt.doctor_name}
              month={periodMonth}
              monthLabel={periodLabel}
              entries={salaryHistory.filter((e) => e.doctor_name.trim().toLowerCase() === String(stmt.doctor_name).trim().toLowerCase())}
              lastAmount={stmt.last_salary_amount ?? null}
              setNotice={setNotice}
              onSaved={() => void loadDoctorStatements()}
            />
          )}
        </div>
      </div>
    </div>
  );
}
