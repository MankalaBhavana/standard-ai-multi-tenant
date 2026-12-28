import { formatPhone, normalizeSearchQuery, splitStoredPhone } from "../lib/phone";
import PhoneInput from "../components/PhoneInput";
import { useEffect, useState } from "react";
import type { Dispatch, FormEvent, SetStateAction } from "react";
import { FiChevronRight, FiEye, FiEyeOff, FiSearch, FiUsers } from "react-icons/fi";
import StatCard from "../components/StatCard";
import { Badge, Button, Checkbox, ConfirmDialog, Input, Label, Select, Table, TableCell, TableHead, TableRow, Tabs, TabsContent, TabsTrigger, Textarea } from "../components/ui";
import { ALL_ASSIGNABLE_MODULES, DEFAULT_MODULE_ACCESS, EMPTY_SIGNUP_FORM, MODULE_OPTIONS, NAV_ITEMS, USER_TYPE_LABELS, USER_TYPE_OPTIONS } from "../lib/constants";
import { apiFetch, reportError } from "../lib/api";
import { formatDate } from "../lib/format";
import { JOB_TITLE_GROUPS, JOB_TITLES } from "../lib/jobRoles";
import { useDoctorDirectory } from "../lib/doctorDirectory";
import type { Employee, ModuleId, Notice, SignupForm } from "../types";

type Props = {
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  canWriteEmployees: boolean;
  isSuperAdmin: boolean;
  currentUsername?: string;
};

function getInitials(name?: string) {
  const parts = (name || "?").trim().split(/\s+/);
  return (parts.length >= 2 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || "?").slice(0, 2)).toUpperCase();
}

type EditForm = {
  full_name: string;
  email: string;
  phone: string;
  department: string;
  address: string;
  emergency_contact: string;
  status: string;
  job_role: string;
  doctor_name: string;
  user_type: SignupForm["user_type"];
  module_access: ModuleId[];
  can_edit_bills: boolean;
  can_edit_registration_date: boolean;
};


const GROUP_LABEL_MAP: Record<string, string> = {
  overview: "Overview Module",
  "patient-reach-ai": "Patient Reach AI",
  "op-management": "OP Management Module",
  emergency: "Emergency / Casualty",
  inpatient: "Inpatient (IPD) Module",
  pharmacy: "Pharmacy Module",
  "lab-diagnostics": "Lab & Diagnostics Department",
  billing: "Billing & Accounts Department",
  admin: "Administration",
};

const MODULE_GROUP_DEFINITIONS: Array<{ title: string; modules: ModuleId[] }> = (() => {
  const groupsMap: Record<string, ModuleId[]> = {};
  
  for (const item of NAV_ITEMS) {
    if (item.module && MODULE_OPTIONS.some((opt) => opt.value === item.module)) {
      const grp = item.group || "overview";
      if (!groupsMap[grp]) {
        groupsMap[grp] = [];
      }
      if (!groupsMap[grp].includes(item.module)) {
        groupsMap[grp].push(item.module);
      }
    }
  }
  
  const order = ["overview", "op-management", "emergency", "inpatient", "pharmacy", "lab-diagnostics", "billing", "admin"];
  for (const k of Object.keys(groupsMap)) {
    if (!order.includes(k)) order.push(k);
  }
  return order
    .filter((key) => groupsMap[key] && groupsMap[key].length > 0)
    .map((key) => ({
      title: GROUP_LABEL_MAP[key] || key,
      modules: groupsMap[key],
    }));
})();

/** "Module name" per granted module (as shown in Module Access); a module limited to some screens lists them in brackets. */
function accessSummary(access: string[]): string {
  const granted = new Set(access);
  const parts = MODULE_OPTIONS.filter((m) => granted.has(m.value)).map((m) => {
    const pages = NAV_ITEMS.filter((n) => n.module === m.value && !n.hidden && granted.has(`page:${n.id}`)).map((n) => n.label);
    return pages.length ? `${m.label} (${pages.join(", ")})` : m.label;
  });
  return parts.length ? parts.join(", ") : "None";
}

type EditRights = { can_edit_bills?: boolean; can_edit_registration_date?: boolean };

/** Rights an Admin or Super Admin grants per employee. Super Admin always has both. */
function EditRightsPanel({ userType, value, onChange }: { userType?: string; value: EditRights; onChange: (change: EditRights) => void }) {
  const always = userType === "super_admin";
  const options = [
    { key: "can_edit_bills" as const, label: "Can edit bills", hint: "Change the amount, discount and tax of a bill (needs Billing access)." },
    { key: "can_edit_registration_date" as const, label: "Can change registration date & time", hint: "Set or correct when a patient was registered (needs Patient Registration access)." },
  ];
  return (
    <fieldset className="span-3 edit-rights">
      <legend>Edit permissions{always ? " (Super Admin always has these)" : ""}</legend>
      {options.map((o) => (
        <label key={o.key} htmlFor={o.key}>
          <Checkbox id={o.key} checked={always || Boolean(value[o.key])} disabled={always} onChange={(e) => onChange({ [o.key]: e.target.checked })} />
          <span><strong>{o.label}</strong><small>{o.hint}</small></span>
        </label>
      ))}
    </fieldset>
  );
}

type ModuleAccessPanelProps = {
  selectedModules: ModuleId[];
  onChange: (modules: ModuleId[]) => void;
};

function ModuleAccessPanel({ selectedModules, onChange }: ModuleAccessPanelProps) {
  const selected = new Set(selectedModules || []);
  const explicitlyGrouped = new Set(MODULE_GROUP_DEFINITIONS.flatMap((group) => group.modules));
  const groups = MODULE_GROUP_DEFINITIONS.map((group) => ({
    ...group,
    options: MODULE_OPTIONS.filter((module) => group.modules.includes(module.value)),
  }));
  const ungrouped = MODULE_OPTIONS.filter((module) => !explicitlyGrouped.has(module.value));
  if (ungrouped.length > 0) groups[groups.length - 1].options.push(...ungrouped);

  // module_access holds module ids plus optional "page:<id>" entries. A module with no page entries is fully open;
  // with page entries it is limited to those screens.
  const pageKey = (id: string) => `page:${id}` as ModuleId;
  const commit = (next: Set<string>) => {
    const modules = ALL_ASSIGNABLE_MODULES.filter((module) => next.has(module));
    const pages = Array.from(next).filter((m) => m.startsWith("page:")) as ModuleId[];
    onChange([...modules, ...pages]);
  };
  const pagesOf = (moduleName: ModuleId) => NAV_ITEMS.filter((item) => item.module === moduleName && !item.hidden);
  const isPageOn = (moduleName: ModuleId, id: string) => {
    if (!selected.has(moduleName)) return false;
    const hasNarrowing = pagesOf(moduleName).some((p) => selected.has(pageKey(p.id)));
    return !hasNarrowing || selected.has(pageKey(id));
  };
  const toggle = (moduleName: ModuleId) => {
    const next = new Set<string>(selected);
    const pageIds = pagesOf(moduleName).map((p) => pageKey(p.id));
    if (next.has(moduleName)) {
      next.delete(moduleName);
      pageIds.forEach((id) => next.delete(id));
    } else {
      next.add(moduleName);
    }
    commit(next);
  };
  const togglePage = (moduleName: ModuleId, id: string) => {
    const pages = pagesOf(moduleName);
    const on = new Set(pages.filter((p) => isPageOn(moduleName, p.id)).map((p) => p.id));
    if (on.has(id)) on.delete(id);
    else on.add(id);
    const next = new Set<string>(selected);
    pages.forEach((p) => next.delete(pageKey(p.id)));
    if (on.size === 0) {
      next.delete(moduleName);
    } else {
      next.add(moduleName);
      if (on.size < pages.length) on.forEach((pid) => next.add(pageKey(pid)));
    }
    commit(next);
  };

  return (
    <section className="employee-module-access span-3" aria-labelledby="employee-module-access-title">
      <div className="employee-module-access-header">
        <div>
          <h5 id="employee-module-access-title">Module Access</h5>
          <p className="muted">Select the modules this employee can access, or tick individual pages inside a module.</p>
        </div>
        <div className="employee-module-access-actions" aria-label="Module permission actions">
          <button type="button" className="employee-module-access-action" onClick={() => onChange([...ALL_ASSIGNABLE_MODULES])}>Select All</button>
          <button type="button" className="employee-module-access-action" onClick={() => onChange([])}>Clear All</button>
        </div>
      </div>

      <div className="employee-module-groups">
        {groups.map((group) => (
          group.options.length > 0 && (
            <section key={group.title} className="employee-module-group" aria-label={group.title}>
              <h6>{group.title}</h6>
              <div className="employee-module-grid">
                {group.options.map((module) => {
                  const checkboxId = `employee-module-${module.value}`;
                  const subPages = pagesOf(module.value);
                  return (
                    <div key={module.value} className="employee-module-option-wrap">
                      <label htmlFor={checkboxId} className="employee-module-option">
                        <Checkbox
                          id={checkboxId}
                          checked={selected.has(module.value)}
                          onChange={() => toggle(module.value)}
                        />
                        <span>{module.label}</span>
                      </label>
                      {subPages.length > 1 && (
                        <div style={{ margin: "2px 0 6px 28px", display: "grid", gap: 2 }} aria-label={`${module.label} pages`}>
                          {subPages.map((page) => {
                            const subId = `employee-module-${module.value}-${page.id}`;
                            return (
                              <label key={page.id} htmlFor={subId} className="employee-module-option" style={{ fontSize: 12, opacity: selected.has(module.value) ? 1 : 0.6 }}>
                                <Checkbox id={subId} checked={isPageOn(module.value, page.id)} onChange={() => togglePage(module.value, page.id)} />
                                <span>{page.label}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )
        ))}
      </div>
    </section>
  );
}

/** Staff phones are kept in the form as "+971 501234567" and split into number + country code when saved. */
function StaffPhoneInput({ value, onChange, required }: { value: string; onChange: (val: string) => void; required?: boolean }) {
  const parts = splitStoredPhone(value);
  return (
    <PhoneInput
      required={required}
      countryCode={parts.countryCode}
      value={parts.value}
      onChange={({ countryCode, value: digits }) => onChange(`${countryCode} ${digits}`)}
    />
  );
}

/** Form strings -> the API's phone / phone_country_code and emergency_contact / emergency_contact_country_code. */
function staffPhoneFields(phone?: string, emergency?: string) {
  const p = splitStoredPhone(phone);
  const e = splitStoredPhone(emergency);
  return {
    phone: p.value, phone_country_code: p.value ? p.countryCode : null,
    emergency_contact: e.value, emergency_contact_country_code: e.value ? e.countryCode : null,
  };
}

type DoctorOption = { doctor_name: string; department?: string };

/** Grouped job titles; a legacy free-text title already saved on an employee stays selectable. */
function JobTitleOptions({ current }: { current?: string }) {
  const legacy = (current || "").trim();
  return (
    <>
      {legacy && !JOB_TITLES.includes(legacy) && <option value={legacy}>{legacy}</option>}
      {JOB_TITLE_GROUPS.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.titles.map((title) => <option key={title} value={title}>{title}</option>)}
        </optgroup>
      ))}
    </>
  );
}

// Clinical departments come from Doctor Scheduling; these cover staff outside the clinical departments.
const SUPPORT_DEPARTMENTS = ["Administration", "Billing & Accounts", "Front Desk / Reception", "Housekeeping", "HR", "IT", "Laboratory", "Nursing", "Pharmacy", "Radiology"];
const OTHER_DEPARTMENT = "__other__";

/** Department picker listing the hospital's departments (Doctor Scheduling) plus support departments; "Other" allows free text. */
function DepartmentField({ value, onChange, options }: { value: string; onChange: (val: string) => void; options: string[] }) {
  const known = options.some((o) => o.toLowerCase() === value.trim().toLowerCase());
  const [other, setOther] = useState(false);
  const showOther = other || (!!value.trim() && !known);
  return (
    <Label>
      Department
      <Select
        value={showOther ? OTHER_DEPARTMENT : (options.find((o) => o.toLowerCase() === value.trim().toLowerCase()) || "")}
        onChange={(e) => {
          if (e.target.value === OTHER_DEPARTMENT) { setOther(true); onChange(known ? "" : value); }
          else { setOther(false); onChange(e.target.value); }
        }}
      >
        <option value="">Select department</option>
        <optgroup label="Clinical departments (Doctor Scheduling)">
          {options.filter((o) => !SUPPORT_DEPARTMENTS.includes(o)).map((o) => <option key={o} value={o}>{o}</option>)}
        </optgroup>
        <optgroup label="Support departments">
          {SUPPORT_DEPARTMENTS.map((o) => <option key={o} value={o}>{o}</option>)}
        </optgroup>
        <option value={OTHER_DEPARTMENT}>Other (type a department)</option>
      </Select>
      {showOther && <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="Type the department name" style={{ marginTop: 6 }} />}
    </Label>
  );
}

/** Random password without look-alike characters (0/O, 1/l/I), so it can be read out or typed by hand. */
function generatePassword(length = 12) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789@#$%";
  const random = crypto.getRandomValues(new Uint32Array(length));
  return Array.from(random, (n) => alphabet[n % alphabet.length]).join("");
}

/** Super Admin only: sets a new password for an employee. */
function ResetPasswordPanel({ employee, setNotice, onClose }: { employee: Employee; setNotice: Props["setNotice"]; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const inputId = `reset-password-${employee.employee_id}`;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    try {
      await apiFetch(`/api/employees/${employee.employee_id}/reset-password`, { method: "POST", body: JSON.stringify({ new_password: password }) });
      setSaved(true);
      setNotice({ type: "success", message: "Password reset. Note it down before closing." });
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number }, "Unable to reset the password.");
    } finally {
      setSaving(false);
    }
  };

  // navigator.clipboard is unavailable over plain http on a network address, so copy from the field itself.
  const copy = () => {
    const input = document.getElementById(inputId) as HTMLInputElement | null;
    if (!input) return;
    setVisible(true);
    input.select();
    const copied = document.execCommand("copy");
    setNotice(copied ? { type: "success", message: "Password copied." } : { type: "warning", message: "Copy failed. Select the password and copy it manually." });
  };

  return (
    <div className="panel">
      <h4>Reset Password</h4>
      <p className="muted">
        {saved
          ? `New sign-in for username "${employee.username}".`
          : `Set a new password for username "${employee.username}". They will be signed out.`}
      </p>
      <form className="grid-form" onSubmit={save}>
        <Label>
          New Password
          <div style={{ position: "relative" }}>
            <Input id={inputId} type={visible ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)}
              readOnly={saved} autoComplete="new-password" minLength={8} required style={{ width: "100%", paddingRight: 40 }} />
            <button type="button" onClick={() => setVisible((v) => !v)} aria-label={visible ? "Hide password" : "Show password"} title={visible ? "Hide password" : "Show password"}
              style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", display: "flex", padding: 4, border: "none", background: "transparent", color: "inherit", cursor: "pointer" }}>
              {visible ? <FiEyeOff size={18} /> : <FiEye size={18} />}
            </button>
          </div>
        </Label>
        <div className="form-actions span-3">
          {!saved && <Button variant="secondary" type="button" onClick={() => { setPassword(generatePassword()); setVisible(true); }}>Generate</Button>}
          <Button variant="secondary" type="button" onClick={copy} disabled={!password}>Copy</Button>
          {!saved && <Button variant="primary" type="submit" disabled={saving}>{saving ? "Saving..." : "Save Password"}</Button>}
          <Button variant="secondary" type="button" onClick={onClose}>{saved ? "Done" : "Cancel"}</Button>
        </div>
      </form>
    </div>
  );
}

/** Super Admin only: dots until the eye is clicked, then the employee's current password. */
function PasswordRow({ employee, setNotice, onReset }: { employee: Employee; setNotice: Props["setNotice"]; onReset: () => void }) {
  const [password, setPassword] = useState<string | null>(null);
  const viewable = employee.user_type !== "super_admin";

  const toggle = async () => {
    if (password !== null) {
      setPassword(null);
      return;
    }
    try {
      const res = await apiFetch<{ available: boolean; password: string | null }>(`/api/employees/${employee.employee_id}/password`);
      if (res.available) setPassword(res.password);
      else setNotice({ type: "warning", message: "This password is not saved yet. It can be viewed after their next sign-in, or reset it now." });
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number }, "Unable to view the password.");
    }
  };

  return (
    <p>
      Password: {password ?? "••••••••"}{" "}
      {viewable && (
        <button type="button" onClick={() => void toggle()} aria-label={password === null ? "Show password" : "Hide password"} title={password === null ? "Show password" : "Hide password"}
          style={{ verticalAlign: "middle", marginRight: 8, padding: 4, border: "none", background: "transparent", color: "inherit", cursor: "pointer" }}>
          {password === null ? <FiEye size={18} /> : <FiEyeOff size={18} />}
        </button>
      )}
      <Button variant="secondary" type="button" onClick={() => { setPassword(null); onReset(); }}>Reset</Button>
    </p>
  );
}

const isDoctorRole = (jobRole?: string) => (jobRole || "").trim().toLowerCase() === "doctor";

function DoctorNameField({ id, value, doctors, onChange }: { id: string; value: string; doctors: DoctorOption[]; onChange: (val: string) => void }) {
  const listId = `${id}-options`;
  return (
    <Label>
      Doctor Name
      <Input
        list={listId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={doctors.length ? "Start typing to pick a doctor" : "No doctors set up in OP schedules yet"}
        required
      />
      <datalist id={listId}>
        {doctors.map((d) => (
          <option key={d.doctor_name} value={d.doctor_name}>{d.department || ""}</option>
        ))}
      </datalist>
      <span className="muted" style={{ fontSize: "0.75rem" }}>This login will only see this doctor's patients.</span>
    </Label>
  );
}

export default function EmployeesPage({ setNotice, canWriteEmployees, isSuperAdmin, currentUsername }: Props) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [stats, setStats] = useState({ total: 0, active: 0, inactive: 0 });
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<SignupForm>(EMPTY_SIGNUP_FORM);
  const [tab, setTab] = useState("list");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Partial<EditForm>>({});
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Employee | null>(null);
  const [deletingEmployee, setDeletingEmployee] = useState(false);
  const [doctors, setDoctors] = useState<DoctorOption[]>([]);
  const { departments: scheduledDepartments } = useDoctorDirectory();
  const departmentOptions = Array.from(new Set([...scheduledDepartments, ...SUPPORT_DEPARTMENTS])).sort((a, b) => a.localeCompare(b));

  const loadEmployees = async (search?: string) => {
    const path = search ? `/api/employees/search?q=${encodeURIComponent(search)}` : "/api/employees";
    const data = await apiFetch<{ employees?: Employee[] }>(path);
    setEmployees(data.employees || []);
  };

  const loadStats = async () => {
    const data = await apiFetch<{ total: number; active: number; inactive: number }>("/api/employees/stats");
    setStats(data);
  };

  useEffect(() => {
    void loadEmployees();
    void loadStats();
    apiFetch<{ doctors?: DoctorOption[] }>("/api/op/doctors")
      .then((data) => setDoctors(data.doctors || []))
      .catch(() => setDoctors([]));
  }, []);

  // Picking a doctor fills Full Name if it is still empty.
  const pickDoctorForAdd = (name: string) =>
    setForm((p) => ({
      ...p, doctor_name: name,
      full_name: p.full_name || (doctors.some((d) => d.doctor_name === name) ? name : p.full_name),
      department: p.department || doctors.find((d) => d.doctor_name === name)?.department || "",
    }));

  const handleAdd = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canWriteEmployees) {
      setNotice({ type: "warning", message: "You do not have permission to add employees." });
      return;
    }
    try {
      const payload = { ...form, ...staffPhoneFields(form.phone, form.emergency_contact), doctor_name: isDoctorRole(form.job_role) ? form.doctor_name.trim() : "" };
      const res = await apiFetch<{ success: boolean; message: string }>("/api/employees", { method: "POST", body: JSON.stringify(payload) });
      if (res.success) {
        setNotice({ type: "success", message: res.message });
        setForm(EMPTY_SIGNUP_FORM);
        void loadEmployees();
        void loadStats();
        setTab("list");
      } else {
        setNotice({ type: "error", message: res.message });
      }
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number });
    }
  };

  const toggleStatus = async (employee: Employee) => {
    if (!canWriteEmployees) {
      setNotice({ type: "warning", message: "You do not have permission to update employee status." });
      return;
    }
    const path = employee.status === "active" ? "deactivate" : "activate";
    try {
      await apiFetch(`/api/employees/${employee.employee_id}/${path}`, { method: "POST" });
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number }, "Unable to change the employee status.");
      return;
    }
    void loadEmployees(query);
    void loadStats();
  };

  const handleDelete = async (employee: Employee) => {
    if (!canWriteEmployees) {
      setNotice({ type: "warning", message: "You do not have permission to delete employees." });
      return;
    }
    await apiFetch(`/api/employees/${employee.employee_id}`, { method: "DELETE" });
    void loadEmployees(query);
    void loadStats();
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeletingEmployee(true);
    try {
      await handleDelete(deleteTarget);
      setNotice({ type: "success", message: `${deleteTarget.full_name || deleteTarget.username} (${deleteTarget.employee_id}) was deleted.` });
      setDeleteTarget(null);
    } catch (error) {
      // e.g. a doctor with payout statements cannot be deleted: show the reason instead of failing silently.
      setDeleteTarget(null);
      reportError(setNotice, error as { message?: string; status?: number }, "Unable to delete the employee.");
    } finally {
      setDeletingEmployee(false);
    }
  };

  const startEdit = (employee: Employee) => {
    if (!canWriteEmployees) {
      setNotice({ type: "warning", message: "You do not have permission to edit employees." });
      return;
    }
    setEditingId(employee.employee_id);
    setEditForm({
      full_name: employee.full_name || "",
      email: employee.email || "",
      phone: formatPhone(employee.phone_country_code, employee.phone) || employee.phone || "",
      department: employee.department || "",
      address: employee.address || "",
      emergency_contact: formatPhone(employee.emergency_contact_country_code, employee.emergency_contact) || employee.emergency_contact || "",
      status: employee.status || "active",
      job_role: employee.job_role || "",
      doctor_name: employee.doctor_name || "",
      user_type: employee.user_type || "normal",
      can_edit_bills: Boolean(employee.can_edit_bills),
      can_edit_registration_date: Boolean(employee.can_edit_registration_date),
      module_access: employee.module_access && employee.module_access.length > 0 ? employee.module_access.filter(mId => ALL_ASSIGNABLE_MODULES.includes(mId) || String(mId).startsWith("page:")) : DEFAULT_MODULE_ACCESS,
    });
  };

  const handleEditSave = async (employeeId: string) => {
    if (!canWriteEmployees) {
      setNotice({ type: "warning", message: "You do not have permission to edit employees." });
      return;
    }
    try {
      const payload = { ...editForm, ...staffPhoneFields(editForm.phone, editForm.emergency_contact), doctor_name: isDoctorRole(editForm.job_role) ? (editForm.doctor_name || "").trim() : "" };
      await apiFetch(`/api/employees/${employeeId}`, { method: "PUT", body: JSON.stringify(payload) });
      setNotice({ type: "success", message: "Employee updated successfully." });
      setEditingId(null);
      void loadEmployees(query);
      void loadStats();
    } catch (error) {
      reportError(setNotice, error as { message?: string; status?: number });
    }
  };

  const deptCounts = employees.reduce<Record<string, number>>((acc, emp) => {
    const key = emp.department || "Unassigned";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  const statusCounts = employees.reduce<Record<string, number>>((acc, emp) => {
    const key = emp.status || "unknown";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  return (
    <section className="panel emp-page">
      <div className="emp-header">
        <div className="emp-title-wrap">
          <span className="emp-title-icon"><FiUsers size={18} /></span>
          <h3>Employee Management</h3>
        </div>

        <Tabs>
          <TabsTrigger active={tab === "list"} onClick={() => setTab("list")}>All Employees</TabsTrigger>
          <TabsTrigger
            active={tab === "add"}
            onClick={() => setTab("add")}
            disabled={!canWriteEmployees}
            title={!canWriteEmployees ? "No permission to add employees." : ""}
          >
            Add New Employee
          </TabsTrigger>
          <TabsTrigger active={tab === "stats"} onClick={() => setTab("stats")}>Statistics</TabsTrigger>
        </Tabs>
      </div>

      <TabsContent>
        {tab === "list" && (
          <>
            <div className="search-bar emp-search-bar">
              <div className="emp-search-input-wrap">
                <FiSearch className="emp-search-icon" size={16} />
                <Input className="search-input-with-icon" value={query} onChange={(e) => setQuery(normalizeSearchQuery(e.target.value, "+91"))} placeholder="Search by name, email, phone, or ID" />
              </div>
              <Button variant="primary" onClick={() => void loadEmployees(query)}>Search</Button>
              <Button variant="secondary" onClick={() => void loadEmployees("")}>Clear</Button>
            </div>

            <div className="employee-list">
              {employees.length === 0 && <p className="muted">No employees found.</p>}
              {employees.map((emp) => (
                <details key={emp.employee_id} className="doc-item emp-row">
                  <summary className="emp-row-summary">
                    <span className="emp-row-left">
                      <span className="emp-avatar">{getInitials(emp.full_name || emp.username)}</span>
                      <span className="emp-name">{emp.full_name || emp.username}</span>
                      <span className={`emp-status-pill ${emp.status === "active" ? "is-active" : "is-inactive"}`}>
                        <span className="emp-status-dot" />
                        {emp.status === "active" ? "Active" : emp.status || "Inactive"}
                      </span>
                    </span>
                    <span className="emp-row-right">
                      <span className="emp-id-mono">{emp.employee_id}</span>
                      <FiChevronRight className="emp-chevron" size={16} />
                    </span>
                  </summary>
                  <div className="detail-grid">
                    <div>
                      <h4>Personal Information</h4>
                      <p>Username: {emp.username}</p>
                      {isSuperAdmin && emp.username?.toLowerCase() !== currentUsername?.toLowerCase() && (
                        <PasswordRow employee={emp} setNotice={setNotice} onReset={() => setResettingId(emp.employee_id)} />
                      )}
                      <p>Full Name: {emp.full_name || "-"}</p>
                      <p>Email: {emp.email || "-"}</p>
                      <p>Phone: {formatPhone(emp.phone_country_code, emp.phone) || emp.phone || "-"}</p>
                      <p>Address: {emp.address || "-"}</p>
                    </div>
                    <div>
                      <h4>Employment Information</h4>
                      <p>Employee ID: {emp.employee_id}</p>
                      <p>User Type: {USER_TYPE_LABELS[emp.user_type || ""] || USER_TYPE_LABELS.normal}</p>
                      <p>Modules: {accessSummary(emp.module_access || DEFAULT_MODULE_ACCESS)}</p>
                      <p>Job Title: {emp.job_role || "-"}</p>
                      {isDoctorRole(emp.job_role) && <p>Linked Doctor: {emp.doctor_name || "Not linked"}</p>}
                      <p>Department: {emp.department || "-"}</p>
                      <p>Status: <Badge variant={emp.status === "active" ? "default" : "destructive"}>{emp.status || "-"}</Badge></p>
                      <p>Date Joined: {formatDate(emp.date_joined)}</p>
                      <p>Emergency Contact: {formatPhone(emp.emergency_contact_country_code, emp.emergency_contact) || emp.emergency_contact || "-"}</p>
                    </div>
                  </div>

                  {editingId === emp.employee_id && (
                    <div className="panel">
                      <h4>Edit Employee Details</h4>
                      <form className="grid-form employee-grid-form" onSubmit={(e) => e.preventDefault()}>
                        <Label>Full Name<Input value={editForm.full_name || ""} onChange={(e) => setEditForm((p) => ({ ...p, full_name: e.target.value }))} /></Label>
                        <Label>Email<Input type="email" value={editForm.email || ""} onChange={(e) => setEditForm((p) => ({ ...p, email: e.target.value }))} /></Label>
                        <Label>
                          Phone
                          <div>
                            <StaffPhoneInput 
                              value={editForm.phone || ""} 
                              onChange={(val) => setEditForm((p) => ({ ...p, phone: val }))} 
                            />
                          </div>
                        </Label>
                        <Label>
                          User Type
                          <Select value={editForm.user_type || "normal"} onChange={(e) => setEditForm((p) => ({ ...p, user_type: e.target.value as SignupForm["user_type"] }))}>
                            {USER_TYPE_OPTIONS.map((role) => (
                              <option key={role.value} value={role.value}>{role.label}</option>
                            ))}
                          </Select>
                        </Label>
                        <Label>
                          Job Title
                          <Select value={editForm.job_role || ""} onChange={(e) => setEditForm((p) => ({ ...p, job_role: e.target.value }))}>
                            <option value="">Select a role</option>
                            <JobTitleOptions current={editForm.job_role} />
                          </Select>
                        </Label>
                        <DepartmentField value={editForm.department || ""} options={departmentOptions} onChange={(val) => setEditForm((p) => ({ ...p, department: val }))} />
                        {isDoctorRole(editForm.job_role) && (
                          <DoctorNameField
                            id={`edit-doctor-${emp.employee_id}`}
                            value={editForm.doctor_name || ""}
                            doctors={doctors}
                            onChange={(val) => setEditForm((p) => ({ ...p, doctor_name: val }))}
                          />
                        )}
                        <Label>
                          Status
                          <Select value={editForm.status || "active"} onChange={(e) => setEditForm((p) => ({ ...p, status: e.target.value }))}>
                            <option value="active">active</option>
                            <option value="inactive">inactive</option>
                          </Select>
                        </Label>
                        {(editForm.user_type || "normal") !== "admin" && (
                          <ModuleAccessPanel
                            selectedModules={editForm.module_access || []}
                            onChange={(modules) => setEditForm((p) => ({ ...p, module_access: modules }))}
                          />
                        )}
                        <EditRightsPanel userType={editForm.user_type} value={editForm} onChange={(change) => setEditForm((p) => ({ ...p, ...change }))} />
                        <Label className="span-3">Address<Textarea rows={2} value={editForm.address || ""} onChange={(e) => setEditForm((p) => ({ ...p, address: e.target.value }))} /></Label>
                        <Label className="span-3">
                          Emergency Contact
                          <div>
                            <StaffPhoneInput 
                              value={editForm.emergency_contact || ""} 
                              onChange={(val) => setEditForm((p) => ({ ...p, emergency_contact: val }))} 
                            />
                          </div>
                        </Label>
                        <div className="form-actions span-3">
                          <Button variant="primary" type="button" onClick={() => void handleEditSave(emp.employee_id)} disabled={!canWriteEmployees}>
                            Save Changes
                          </Button>
                          <Button variant="secondary" type="button" onClick={() => setEditingId(null)}>Cancel</Button>
                        </div>
                      </form>
                    </div>
                  )}

                  {isSuperAdmin && resettingId === emp.employee_id && (
                    <ResetPasswordPanel employee={emp} setNotice={setNotice} onClose={() => setResettingId(null)} />
                  )}

                  <div className="form-actions">
                    {editingId !== emp.employee_id && <Button variant="secondary" onClick={() => startEdit(emp)}>Edit</Button>}
                    <Button variant="secondary" onClick={() => void toggleStatus(emp)} disabled={!canWriteEmployees || (emp.user_type === "super_admin" && emp.status === "active")}
                      title={emp.user_type === "super_admin" && emp.status === "active" ? "Super Admin accounts are protected and cannot be deactivated" : undefined}>
                      {emp.status === "active" ? "Deactivate" : "Activate"}
                    </Button>
                    <Button variant="destructive" onClick={() => setDeleteTarget(emp)} disabled={!canWriteEmployees || emp.user_type === "super_admin"}
                      title={emp.user_type === "super_admin" ? "Super Admin accounts are protected and cannot be deleted" : undefined}>
                      Delete
                    </Button>
                  </div>
                </details>
              ))}
            </div>
          </>
        )}

        {tab === "add" && (
          <div className="panel">
            <h4>Add New Employee</h4>
            <form className="grid-form employee-grid-form" onSubmit={handleAdd}>
              <Label>Username<Input value={form.username} onChange={(e) => setForm((p) => ({ ...p, username: e.target.value }))} required /></Label>
              <Label>Password<Input type="password" value={form.password} onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))} required /></Label>
              <Label>Full Name<Input value={form.full_name} onChange={(e) => setForm((p) => ({ ...p, full_name: e.target.value }))} required /></Label>
              <Label>Email<Input type="email" value={form.email} onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))} /></Label>
              <Label>
                Phone
                <div>
                  <StaffPhoneInput 
                    value={form.phone} 
                    onChange={(val) => setForm((p) => ({ ...p, phone: val }))} 
                    required 
                  />
                </div>
              </Label>
              <Label>
                User Type
                <Select value={form.user_type} onChange={(e) => setForm((p) => ({ ...p, user_type: e.target.value as SignupForm["user_type"] }))} required>
                  {USER_TYPE_OPTIONS.map((role) => (
                    <option key={role.value} value={role.value}>{role.label}</option>
                  ))}
                </Select>
              </Label>
              <Label>
                Job Title
                <Select value={form.job_role} onChange={(e) => setForm((p) => ({ ...p, job_role: e.target.value }))} required>
                  <option value="">Select a role</option>
                  <JobTitleOptions current={form.job_role} />
                </Select>
              </Label>
              <DepartmentField value={form.department || ""} options={departmentOptions} onChange={(val) => setForm((p) => ({ ...p, department: val }))} />
              {isDoctorRole(form.job_role) && (
                <DoctorNameField id="add-doctor" value={form.doctor_name} doctors={doctors} onChange={pickDoctorForAdd} />
              )}
              {form.user_type !== "admin" && (
                <ModuleAccessPanel
                  selectedModules={form.module_access}
                  onChange={(modules) => setForm((p) => ({ ...p, module_access: modules }))}
                />
              )}
              <EditRightsPanel userType={form.user_type} value={form} onChange={(change) => setForm((p) => ({ ...p, ...change }))} />
              <Label className="span-3">Address<Textarea rows={2} value={form.address} onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))} /></Label>
              <Label className="span-3">
                Emergency Contact
                <div>
                  <StaffPhoneInput 
                    value={form.emergency_contact} 
                    onChange={(val) => setForm((p) => ({ ...p, emergency_contact: val }))} 
                  />
                </div>
              </Label>
              <div className="form-actions span-3">
                <Button variant="primary" type="submit">Add Employee</Button>
                <Button variant="secondary" type="button" onClick={() => setForm(EMPTY_SIGNUP_FORM)}>Reset</Button>
              </div>
            </form>
          </div>
        )}

        {tab === "stats" && (
          <div>
            <div className="stat-grid">
              <StatCard label="Total Employees" value={stats.total} />
              <StatCard label="Active Employees" value={stats.active} />
              <StatCard label="Inactive Employees" value={stats.inactive} />
            </div>

            <div className="panel">
              <h4>Department Distribution</h4>
              <div className="bar-chart">
                {Object.entries(deptCounts).map(([dept, count]) => (
                  <div key={dept} className="bar-row">
                    <span>{dept}</span>
                    <div className="bar">
                      <div style={{ width: `${(count / Math.max(1, employees.length)) * 100}%` }} />
                    </div>
                    <span>{count}</span>
                  </div>
                ))}
              </div>

              <h4>Status Distribution</h4>
              <div className="bar-chart">
                {Object.entries(statusCounts).map(([status, count]) => (
                  <div key={status} className="bar-row">
                    <span>{status}</span>
                    <div className="bar">
                      <div style={{ width: `${(count / Math.max(1, employees.length)) * 100}%` }} />
                    </div>
                    <span>{count}</span>
                  </div>
                ))}
              </div>

              <h4>All Employees (Table View)</h4>
              <Table>
                <TableHead>
                  <TableCell>Employee ID</TableCell>
                  <TableCell>Name</TableCell>
                  <TableCell>User Type</TableCell>
                  <TableCell>Department</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell>Date Joined</TableCell>
                </TableHead>
                {employees.map((emp) => (
                  <TableRow key={`table-${emp.employee_id}`}>
                    <TableCell>{emp.employee_id}</TableCell>
                    <TableCell>{emp.full_name || emp.username}</TableCell>
                    <TableCell>{USER_TYPE_LABELS[emp.user_type || ""] || USER_TYPE_LABELS.normal}</TableCell>
                    <TableCell>{emp.department || "-"}</TableCell>
                    <TableCell>{emp.status || "-"}</TableCell>
                    <TableCell>{formatDate(emp.date_joined)}</TableCell>
                  </TableRow>
                ))}
              </Table>
            </div>
          </div>
        )}
      </TabsContent>
      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        loading={deletingEmployee}
        title="Delete employee?"
        description={
          deleteTarget
            ? `This will permanently remove ${deleteTarget.full_name || deleteTarget.username} (${deleteTarget.employee_id}).`
            : "This action cannot be undone."
        }
        confirmLabel="Delete Employee"
      />
    </section>
  );
}
