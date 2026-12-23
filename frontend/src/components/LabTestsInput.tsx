import { useEffect, useState } from "react";
import type { KeyboardEvent } from "react";
import { apiFetch } from "../lib/api";

type CatalogueTest = { name: string; service_type?: string | null };

type Props = {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
};

/** Comma-separated tests. The test being typed is matched against the Test Catalogue; any other text is kept as typed. */
export default function LabTestsInput({ value, onChange, className, placeholder }: Props) {
  const [catalogue, setCatalogue] = useState<CatalogueTest[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  useEffect(() => {
    apiFetch<{ tests?: CatalogueTest[] }>("/api/prescriptions/test-catalogue", { background: true })
      .then((data) => setCatalogue(data.tests || []))
      .catch(() => setCatalogue([])); // no suggestions; typing still works
  }, []);

  const parts = value.split(",");
  const term = (parts.pop() || "").trim().toLowerCase();
  const chosen = new Set(parts.map((p) => p.trim().toLowerCase()));
  const matches = catalogue
    .filter((t) => {
      const name = t.name.toLowerCase();
      return name.includes(term) && name !== term && !chosen.has(name);
    })
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(term)) - Number(a.name.toLowerCase().startsWith(term)));
  const show = open && matches.length > 0;

  const pick = (name: string) => {
    onChange(`${[...parts.map((p) => p.trim()).filter(Boolean), name].join(", ")}, `);
    setActive(-1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") setOpen(false);
    if (!show) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i < 0 && step < 0 ? matches.length - 1 : (i + step + matches.length) % matches.length));
    } else if (event.key === "Enter" && matches[active]) {
      event.preventDefault();
      pick(matches[active].name);
    }
  };

  return (
    <div style={{ position: "relative" }}>
      <input
        type="text"
        className={className}
        style={{ width: "100%" }}
        placeholder={placeholder}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-expanded={show}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(-1); }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {show && (
        <ul role="listbox" style={{ position: "absolute", zIndex: 30, left: 0, right: 0, top: "100%", margin: "4px 0 0", padding: 4, listStyle: "none",
          maxHeight: 220, overflowY: "auto", background: "#fff", border: "1px solid #cbd5e1", borderRadius: 8, boxShadow: "0 8px 20px rgba(15, 23, 42, 0.12)" }}>
          {matches.map((t, i) => (
            <li key={`${t.name}-${i}`} role="option" aria-selected={i === active}
              ref={i === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              onMouseDown={(e) => { e.preventDefault(); pick(t.name); }}
              style={{ padding: "6px 10px", borderRadius: 6, cursor: "pointer", fontSize: 13, background: i === active ? "#e2e8f0" : "transparent" }}>
              {t.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
