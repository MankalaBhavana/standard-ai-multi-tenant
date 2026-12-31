import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MdNotifications, MdNotificationsActive } from "react-icons/md";
import { apiFetch } from "../lib/api";
import { useLiveRefresh } from "../lib/useLiveRefresh";
import type { IpRequest } from "../lib/useIpRequests";
import { useNotificationSlot } from "./notificationSlot";

type Batch = { medicine_name: string; qty_available: number; expiry_date?: string | null; master_reorder_level?: number | null };
type Encounter = { id: number; patient_id: string; patient_first_name?: string | null; patient_last_name?: string | null; triage_priority?: string | null };
type Indent = { patient_id: string; patient_name?: string; status: string; items?: { id: number; medicine_name: string; status: string; quantity_ordered: number; quantity_dispensed?: number }[] };

type Dose = { id: number; medicine_name: string; dose?: string | null; status: string; scheduled_time: string; notes?: string | null; overdue?: boolean; upcoming?: boolean };
type WardPatient = {
  patient_id: string; patient_name: string; ward?: string; bed_no?: string; due: Dose[]; not_given: Dose[]; awaiting_pharmacy: string[];
  vitals?: { bp?: string | null; pulse?: number | null; temperature?: number | null; spo2?: number | null; recorded_at?: string } | null;
};

/** `id` names the situation, not the wording: a removed line comes back when the situation changes. */
type Line = { id: string; text: string };

/** Removed lines are remembered on this device for a day, then shown again if still unresolved. */
const REMOVED_FOR_MS = 24 * 3600000;
function loadRemoved(key: string): Record<string, number> {
  try {
    const saved: Record<string, number> = JSON.parse(localStorage.getItem(key) || "{}");
    return Object.fromEntries(Object.entries(saved).filter(([, at]) => Date.now() - at < REMOVED_FOR_MS));
  } catch {
    return {};
  }
}

type Arrival = { id: number; patient_id: string; patient_name: string; token_no?: number | null; doctor_name?: string | null; status: string; time?: string };
type TestLine = { id: number; patient_id: string; patient_name?: string; service_name: string; priority?: string };
type Payment = { id: number; patient_id: string; patient_name?: string; module?: string; due: string };
type Feed = { persona: string; arrivals: Arrival[]; lab_pending: TestLine[]; lab_results: TestLine[]; payments: Payment[] };

/** The kinds of notification each role is told about. Roles not listed get whatever their screens allow. */
const ROLE_GROUPS: Record<string, string[]> = {
  doctor: ["arrivals", "er", "results", "not-given"],
  nurse: ["er", "ip", "give", "not-given", "awaiting"],
  pharmacist: ["orders", "out", "low", "expired", "expiring"],
  receptionist: ["arrivals", "er", "ip"],
  lab_technician: ["lab"],
  billing: ["payments"],
};
const roleHears = (persona: string, key: string) => !ROLE_GROUPS[persona] || ROLE_GROUPS[persona].includes(key);

function feedGroups(feed: Feed, can: { arrivals: boolean; lab: boolean; payments: boolean }): Group[] {
  const doctor = feed.persona === "doctor";
  const person = (r: { patient_name?: string; patient_id: string }) => `${r.patient_name || "Patient"} (${r.patient_id})`;
  return [
    { key: "arrivals", title: doctor ? "Your patients arriving" : "Patients arriving", page: doctor ? "doctor-prescription" : "op-queue-management", tone: "amber",
      lines: can.arrivals ? feed.arrivals.map((a) => ({ id: `${a.id}|${a.status}`,
        text: [`${person(a)} ${a.status === "checked_in" ? "has checked in" : "is arriving"}`, a.token_no ? `Token ${a.token_no}` : "", a.time,
          !doctor && a.doctor_name ? `Dr. ${a.doctor_name.replace(/^dr\.?\s*/i, "")}` : ""].filter(Boolean).join(" · ") })) : [] },
    { key: "results", title: "Test results ready", page: "doctors-history", tone: "amber",
      lines: feed.lab_results.map((t) => ({ id: String(t.id), text: `${person(t)}: ${t.service_name}` })) },
    { key: "lab", title: "Tests waiting", page: "diag-laboratory", tone: "amber",
      lines: can.lab ? feed.lab_pending.map((t) => ({ id: String(t.id), text: `${person(t)}: ${t.service_name}${t.priority && t.priority !== "Routine" ? ` · ${t.priority}` : ""}` })) : [] },
    { key: "payments", title: "Payments pending", page: "billing-overview", tone: "amber",
      lines: can.payments ? feed.payments.map((p) => ({ id: `${p.id}|${p.due}`, text: `${person(p)}: ₹${p.due} due · ${p.module || "OP"}` })) : [] },
  ];
}

type Group = { key: string; title: string; page: string; tone: "red" | "amber"; lines: Line[] };

/** Medicines judged the same way as Inventory / Stock: all batches of a name together against its reorder level. */
function stockGroups(batches: Batch[]): Group[] {
  const today = new Date().toLocaleDateString("en-CA");
  const soon = new Date(Date.now() + 30 * 86400000).toLocaleDateString("en-CA");
  const medicines = new Map<string, { name: string; total: number; level: number }>();
  const expired: Line[] = [];
  const expiring: Line[] = [];
  for (const b of batches) {
    const name = (b.medicine_name || "").trim();
    if (!name) continue;
    const m = medicines.get(name.toLowerCase()) || { name, total: 0, level: 10 };
    m.total += Number(b.qty_available || 0);
    if (b.master_reorder_level != null) m.level = b.master_reorder_level;
    medicines.set(name.toLowerCase(), m);
    const expiry = (b.expiry_date || "").slice(0, 10);
    if (expiry && b.qty_available > 0) {
      if (expiry <= today) expired.push({ id: `${name}|${expiry}`, text: `${name} · ${b.qty_available} units expired ${expiry}` });
      else if (expiry <= soon) expiring.push({ id: `${name}|${expiry}`, text: `${name} · ${b.qty_available} units expire ${expiry}` });
    }
  }
  const all = [...medicines.values()].sort((a, b) => a.total - b.total || a.name.localeCompare(b.name));
  return [
    { key: "out", title: "Out of stock", page: "pharmacy-inventory", tone: "red", lines: all.filter((m) => m.total <= 0).map((m) => ({ id: m.name, text: m.name })) },
    { key: "low", title: "Low stock", page: "pharmacy-inventory", tone: "amber", lines: all.filter((m) => m.total > 0 && m.total <= m.level).map((m) => ({ id: `${m.name}|${m.total}`, text: `${m.name} · ${m.total} left (reorder at ${m.level})` })) },
    { key: "expired", title: "Expired stock", page: "pharmacy-inventory", tone: "red", lines: expired },
    { key: "expiring", title: "Expiring within 30 days", page: "pharmacy-inventory", tone: "amber", lines: expiring },
  ];
}

const clock = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** The ward round at a glance: what each admitted patient is due, what was not given, and their latest vitals. */
function wardGroups(patients: WardPatient[], showAwaiting: boolean): Group[] {
  const who = (p: WardPatient) => `${p.patient_name} · ${p.ward || "Ward"} / ${p.bed_no || "-"}`;
  const condition = (p: WardPatient) => {
    const v = p.vitals;
    const parts = v ? [v.bp && `BP ${v.bp}`, v.pulse && `Pulse ${v.pulse}`, v.temperature && `Temp ${v.temperature}`, v.spo2 && `SpO2 ${v.spo2}%`].filter(Boolean) : [];
    return parts.length ? parts.join(", ") : "no vitals recorded";
  };
  const name = (d: Dose) => [d.medicine_name, d.dose].filter(Boolean).join(" ");
  // One line per patient and medicine, however many doses of it are waiting.
  const due = patients.flatMap((p) => [...new Set(p.due.map(name))].map((medicine) => {
    const doses = p.due.filter((d) => name(d) === medicine);
    const late = doses.filter((d) => d.overdue).length;
    const state = late ? `${late} overdue since` : doses[0].upcoming ? "next at" : "due now,";
    const newest = late ? doses.filter((d) => d.overdue)[late - 1] : doses[0];
    return {
      id: `${p.patient_id}|${medicine}|${late ? "late" : doses[0].upcoming ? "next" : "due"}|${newest.id}`,
      urgency: late ? 0 : doses[0].upcoming ? 2 : 1,
      text: `${who(p)}: ${medicine} · ${state} ${clock(doses[0].scheduled_time)} · ${condition(p)}`,
    };
  })).sort((a, b) => a.urgency - b.urgency);
  return [
    { key: "give", title: "Medicines to give", page: "nurse-station", tone: "red", lines: due.map(({ id, text }) => ({ id, text })) },
    { key: "not-given", title: "Doses not given (24 hours)", page: "nurse-station", tone: "amber",
      lines: patients.flatMap((p) => p.not_given.map((d) => ({ id: `${d.id}|${d.status}`, text: `${who(p)}: ${name(d)} ${d.status}${d.notes ? ` – ${d.notes}` : ""} · ${condition(p)}` }))) },
    { key: "awaiting", title: "Waiting for pharmacy", page: "nurse-station", tone: "amber",
      lines: showAwaiting ? patients.flatMap((p) => p.awaiting_pharmacy.map((m) => ({ id: `${p.patient_id}|${m}`, text: `${who(p)}: ${m}` }))) : [] },
  ];
}

const patientName = (e: Encounter) => `${e.patient_first_name || ""} ${e.patient_last_name || ""}`.trim() || e.patient_id;

/**
 * Things that need attention, limited to the screens this login can open. Everything is read
 * in the background (it does not keep an idle session signed in) and refreshes by itself.
 */
export default function NotificationBell({ showArrivals, showLab, showPayments, onNewArrival, storageKey, showStock, showNursing, showOrders, showEmergency, ipRequests, showIp, onOpen, onNewEmergency }: {
  storageKey: string;
  showArrivals: boolean;
  showLab: boolean;
  showPayments: boolean;
  onNewArrival: (name: string, uhid: string) => void;
  showStock: boolean;
  showNursing: boolean;
  showOrders: boolean;
  showEmergency: boolean;
  showIp: boolean;
  ipRequests: IpRequest[];
  onOpen: (page: string) => void;
  onNewEmergency: (name: string, uhid: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [removed, setRemoved] = useState(() => loadRemoved(storageKey));
  const keepRemoved = (next: Record<string, number>) => {
    setRemoved(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* kept until the page closes */ }
  };
  const [batches, setBatches] = useState<Batch[]>([]);
  const [emergencies, setEmergencies] = useState<Encounter[]>([]);
  const [indents, setIndents] = useState<Indent[]>([]);
  const [ward, setWard] = useState<WardPatient[]>([]);
  // Nothing is listed until the server has said which role this login is.
  const [feed, setFeed] = useState<Feed | null>(null);
  const seenArrivals = useRef<Set<number> | null>(null);
  const seen = useRef<Set<number> | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const slot = useNotificationSlot();

  // A failed read keeps what was last shown; the next one tries again.
  const loadStock = useCallback(async () => {
    if (!showStock) return;
    try {
      setBatches((await apiFetch<{ batches?: Batch[] }>("/api/pharmacy/stock", { background: true })).batches || []);
    } catch { /* next read */ }
  }, [showStock]);

  const loadPatients = useCallback(async () => {
    let persona = "";
    try {
      const next = await apiFetch<Feed>("/api/notifications", { background: true });
      persona = next.persona;
      setFeed(next);
      if (persona === "doctor" && showArrivals) {
        if (seenArrivals.current) next.arrivals.filter((a) => !seenArrivals.current!.has(a.id)).forEach((a) => onNewArrival(a.patient_name, a.patient_id));
        seenArrivals.current = new Set([...(seenArrivals.current || []), ...next.arrivals.map((a) => a.id)]);
      }
    } catch { /* next read */ }
    if (showEmergency) {
      try {
        const list = (await apiFetch<{ encounters?: Encounter[] }>("/api/encounters?encounter_type=EMERGENCY&active_only=true", { background: true })).encounters || [];
        setEmergencies(list);
        if (seen.current && persona && roleHears(persona, "er")) list.filter((e) => !seen.current!.has(e.id)).forEach((e) => onNewEmergency(patientName(e), e.patient_id));
        seen.current = new Set([...(seen.current || []), ...list.map((e) => e.id)]);
      } catch { /* next read */ }
    }
    if (showNursing) {
      try {
        setWard((await apiFetch<{ patients?: WardPatient[] }>("/api/emar/ward-status", { background: true })).patients || []);
      } catch { /* next read */ }
    }
    if (showOrders) {
      try {
        setIndents((await apiFetch<{ indents?: Indent[] }>("/api/pharmacy/ward-indents", { background: true })).indents || []);
      } catch { /* next read */ }
    }
  }, [showEmergency, showNursing, showOrders, onNewEmergency, showArrivals, onNewArrival]);

  useEffect(() => { void loadStock(); }, [loadStock]);
  useEffect(() => { void loadPatients(); }, [loadPatients]);
  useLiveRefresh(loadStock, 30000);
  useLiveRefresh(loadPatients, 10000);

  useEffect(() => {
    if (!open) return;
    void loadStock();
    void loadPatients();
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open, loadStock, loadPatients]);

  const orders = indents.filter((i) => i.status !== "cancelled").flatMap((i) => (i.items || [])
    .filter((it) => it.status !== "cancelled" && it.quantity_ordered > (it.quantity_dispensed || 0))
    .map((it) => ({ id: String(it.id), text: `${it.medicine_name} · ${it.quantity_ordered - (it.quantity_dispensed || 0)} for ${i.patient_name || i.patient_id}` })));
  let groups: Group[] = [
    ...(showEmergency ? [{ key: "er", title: "Emergency patients", page: "emergency-worklist", tone: "red" as const, lines: emergencies.map((e) => ({ id: `${e.id}|${e.triage_priority || ""}`, text: `${patientName(e)} · ${e.patient_id}${e.triage_priority ? ` · ${e.triage_priority}` : " · not triaged"}` })) }] : []),
    ...(showIp ? [{ key: "ip", title: "Waiting for admission", page: "ip-admission", tone: "amber" as const, lines: ipRequests.map((r) => ({ id: r.patient_id, text: `${r.patient_name} · ${r.patient_id}` })) }] : []),
    ...(showNursing ? wardGroups(ward, !showOrders) : []),
    ...(showOrders ? [{ key: "orders", title: "Medicines to issue", page: "pharmacy-ip-dispense", tone: "amber" as const, lines: orders }] : []),
    ...(showStock ? stockGroups(batches) : []),
    ...(feed ? feedGroups(feed, { arrivals: showArrivals, lab: showLab, payments: showPayments }) : []),
  ];
  const persona = feed?.persona;
  groups = groups.filter((g) => persona !== undefined && roleHears(persona, g.key));
  // A doctor reads about their own inpatients on Doctor Clinicals, not on the Nursing Station.
  if (persona === "doctor") groups = groups.map((g) => (g.key === "not-given" ? { ...g, page: "doctor-clinicals" } : g));
  const order = ["er", "arrivals", "give", "ip", "orders", "results", "lab", "not-given", "awaiting", "payments", "out", "low", "expired", "expiring"];
  groups.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  const keyOf = (g: Group, line: Line) => `${g.key}|${line.id}`;
  const hidden = groups.reduce((n, g) => n + g.lines.filter((l) => keyOf(g, l) in removed).length, 0);
  groups = groups.map((g) => ({ ...g, lines: g.lines.filter((l) => !(keyOf(g, l) in removed)) })).filter((g) => g.lines.length > 0);
  const remove = (g: Group, lines: Line[]) => keepRemoved({ ...removed, ...Object.fromEntries(lines.map((l) => [keyOf(g, l), Date.now()])) });
  const total = groups.reduce((n, g) => n + g.lines.length, 0);
  const urgent = groups.some((g) => g.key === "er");

  const bell = (
    <div className={slot ? "notify-inline" : "notify-bar"} ref={box}>
      <button type="button" className={`notify-bell${total ? " has-items" : ""}${urgent ? " urgent" : ""}`} onClick={() => setOpen((v) => !v)}
        aria-expanded={open} aria-label={`Notifications (${total})`} title={urgent ? "Emergency patient waiting" : "Notifications"}>
        {total ? <MdNotificationsActive size={20} aria-hidden="true" /> : <MdNotifications size={20} aria-hidden="true" />}
        {total > 0 && <span className="notify-count">{total > 99 ? "99+" : total}</span>}
      </button>
      {open && (
        <div className="notify-panel" role="group" aria-label="Notifications">
          {groups.length === 0 && <p className="notify-empty">Nothing needs attention.</p>}
          {groups.map((g) => (
            <section key={g.key}>
              <div className="notify-head">
                <button type="button" className={`notify-title ${g.tone}`} onClick={() => { setOpen(false); onOpen(g.page); }}>
                  <span>{g.title} ({g.lines.length})</span><span aria-hidden="true">Open ›</span>
                </button>
                <button type="button" className="notify-clear" aria-label={`Clear all: ${g.title}`} onClick={() => remove(g, g.lines)}>Clear all</button>
              </div>
              <ul>
                {g.lines.slice(0, 5).map((line) => (
                  <li key={line.id}>
                    <span>{line.text}</span>
                    <button type="button" className="notify-remove" aria-label={`Remove: ${line.text}`} title="Remove" onClick={() => remove(g, [line])}>✕</button>
                  </li>
                ))}
                {g.lines.length > 5 && <li className="notify-more">and {g.lines.length - 5} more</li>}
              </ul>
            </section>
          ))}
          {hidden > 0 && <button type="button" className="notify-restore" onClick={() => keepRemoved({})}>Show removed ({hidden})</button>}
        </div>
      )}
    </div>
  );
  return slot ? createPortal(bell, slot) : bell;
}
