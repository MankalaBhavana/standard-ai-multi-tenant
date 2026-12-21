import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Button, Input, Modal } from "./ui";
import { apiFetch, reportError } from "../lib/api";
import { announceTitles } from "../lib/titleOptions";
import type { TitleOption } from "../lib/titleOptions";
import type { Notice } from "../types";

type Props = { setNotice: Dispatch<SetStateAction<Notice | null>>; canEdit?: boolean };

const selectStyle = { height: 38, borderRadius: 8, border: "1px solid #cbd5e1", padding: "0 10px", background: "#fff" } as const;

/** Add, change and delete the patient name titles (Mr, Mrs, Dr ...). Used in Master Setup and from the registration forms. */
export default function TitleManager({ setNotice, canEdit = true }: Props) {
  const [titles, setTitles] = useState<TitleOption[] | null>(null);
  const [label, setLabel] = useState("");
  const [gender, setGender] = useState<TitleOption["gender"]>("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiFetch<{ titles: TitleOption[] }>("/api/master-setup/titles")
      .then((r) => setTitles(r.titles || []))
      .catch((e) => reportError(setNotice, e as { message?: string; status?: number }, "Unable to load the titles."));
  }, [setNotice]);

  const add = () => {
    const clean = label.replace(/\s+/g, " ").trim().replace(/\.$/, "");
    if (!clean) return;
    if ((titles || []).some((t) => t.label.toLowerCase() === clean.toLowerCase())) {
      setNotice({ type: "warning", message: `'${clean}' is already in the list.` });
      return;
    }
    setTitles([...(titles || []), { label: clean, gender }]);
    setLabel("");
    setGender("");
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await apiFetch<{ titles: TitleOption[] }>("/api/master-setup/titles", { method: "PUT", body: JSON.stringify({ titles }) });
      setTitles(r.titles);
      announceTitles(r.titles);
      setNotice({ type: "success", message: "Titles saved." });
    } catch (e) {
      reportError(setNotice, e as { message?: string; status?: number }, "Unable to save the titles.");
    } finally {
      setSaving(false);
    }
  };

  if (!titles) return <p className="muted">Loading titles...</p>;
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <p className="muted" style={{ margin: 0 }}>These are the options in the Title box of Patient Registration and Pre-booking. If a gender is set, it is filled in automatically when the title is chosen.</p>
      <div className="module-inline-actions" style={{ flexWrap: "wrap" }}>
        <Input value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} placeholder="New title (e.g. Dr, Master, Baby)" aria-label="New title" disabled={!canEdit} maxLength={12} style={{ maxWidth: 240 }} />
        <select value={gender} onChange={(e) => setGender(e.target.value as TitleOption["gender"])} aria-label="Gender for the new title" disabled={!canEdit} style={selectStyle}>
          <option value="">No gender</option><option value="Male">Male</option><option value="Female">Female</option>
        </select>
        <Button type="button" variant="primary" onClick={add} disabled={!canEdit || !label.trim()}>Add</Button>
      </div>
      {titles.length === 0 ? <p className="muted" style={{ margin: 0 }}>No titles. The Title box will be empty.</p> : (
        <div style={{ display: "grid", gap: 8 }}>
          {titles.map((t, i) => (
            <div key={t.label} style={{ display: "flex", alignItems: "center", gap: 10, border: "1px solid #e2e8f0", borderRadius: 8, padding: "6px 10px" }}>
              <strong style={{ minWidth: 70 }}>{t.label}</strong>
              <select value={t.gender} disabled={!canEdit} aria-label={`Gender for ${t.label}`} onChange={(e) => setTitles(titles.map((x, k) => (k === i ? { ...x, gender: e.target.value as TitleOption["gender"] } : x)))} style={{ ...selectStyle, flex: 1 }}>
                <option value="">No gender</option><option value="Male">Sets Male</option><option value="Female">Sets Female</option>
              </select>
              <Button type="button" variant="destructive" disabled={!canEdit} onClick={() => setTitles(titles.filter((_, k) => k !== i))}>Delete</Button>
            </div>
          ))}
        </div>
      )}
      <div><Button type="button" variant="primary" onClick={() => void save()} disabled={!canEdit || saving}>{saving ? "Saving..." : "Save titles"}</Button></div>
    </div>
  );
}

/** A small "Manage" button for the Title box that opens the title list in a dialog. */
export function ManageTitlesButton({ setNotice }: { setNotice: Props["setNotice"] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="Add, change or delete titles" aria-label="Manage titles"
        style={{ flexShrink: 0, width: 36, height: 40, border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff", cursor: "pointer", fontSize: 16, color: "#1B3B5A" }}>⚙</button>
      <Modal open={open} onClose={() => setOpen(false)} title="Manage titles">
        <TitleManager setNotice={setNotice} />
      </Modal>
    </>
  );
}
