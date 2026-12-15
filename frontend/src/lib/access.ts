import type { User } from "../types";
import { NAV_ITEMS } from "./constants";

/** Sub-module access: module_access can hold "page:<nav id>" entries that narrow a module to specific screens.
 * A module with no page entries is fully open (the original behaviour). Hidden nav items are never restricted. */
export function pageBlockedByAccess(access: string[] | undefined, itemId: string, moduleId: string | undefined): boolean {
  if (!access || !moduleId) return false;
  const modulePages = NAV_ITEMS.filter((item) => item.module === moduleId && !item.hidden).map((item) => item.id);
  const target = NAV_ITEMS.find((item) => item.id === itemId);
  if (!target || target.hidden || !modulePages.includes(itemId)) return false;
  const restricted = modulePages.some((id) => access.includes(`page:${id}`));
  return restricted && !access.includes(`page:${itemId}`);
}

/**
 * Doctor whose patients this login is limited to, or null when unrestricted.
 * Mirrors security.scoped_doctor_name on the backend (which is what actually enforces it):
 * only non-admin employees with job title Doctor and a linked doctor profile are scoped.
 */
/** Nursing staff (job title mentions nurse / matron / ward sister); mirrors nurse_assignments.is_nurse_title. */
export function isNurseUser(user: User | null | undefined): boolean {
  if (!user || user.user_type === "admin" || user.user_type === "super_admin") return false;
  const job = (user.job_role || "").trim().toLowerCase();
  return ["nurs", "matron", "ward sister"].some((k) => job.includes(k));
}

/** Doctor staff (job title is "doctor"); always has access to their scoped RoleDashboard. */
export function isDoctorUser(user: User | null | undefined): boolean {
  if (!user || user.user_type === "admin" || user.user_type === "super_admin") return false;
  return (user.job_role || "").trim().toLowerCase() === "doctor";
}

export function getScopedDoctor(user: User | null | undefined): string | null {
  if (!user || user.user_type === "admin" || user.user_type === "super_admin") return null;
  if ((user.job_role || "").trim().toLowerCase() !== "doctor") return null;
  const name = (user.doctor_name || "").trim();
  return name || null;
}

/**
 * Hospital-wide executive figures (all revenue, collections, beds, every patient's activity).
 * Mirrors deps.can_view_hospital_overview on the backend, which enforces it:
 * Admin and Super Admin, or an employee an admin granted the Analysis module ("analytics").
 */
export function canViewHospitalOverview(user: User | null | undefined): boolean {
  if (!user) return false;
  if (user.user_type === "admin" || user.user_type === "super_admin") return true;
  return Array.isArray(user.module_access) && user.module_access.includes("analytics");
}
