import { useMemo } from "react";

export type ModuleInfo = { key: string; label: string; group: string; description: string };

type Props = {
  catalog: ModuleInfo[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
};

/** Grouped checklist for choosing which modules a hospital may use. */
export default function ModulePicker({ catalog, selected, onChange }: Props) {
  const groups = useMemo(() => {
    const map = new Map<string, ModuleInfo[]>();
    catalog.forEach((m) => map.set(m.group, [...(map.get(m.group) || []), m]));
    return [...map.entries()];
  }, [catalog]);

  const setMany = (keys: string[], on: boolean) => {
    const next = new Set(selected);
    keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
    onChange(next);
  };
  const toggle = (key: string) => setMany([key], !selected.has(key));

  return (
    <div className="pc-mod">
      <div className="pc-mod-bar">
        <span><b>{selected.size}</b> of {catalog.length} modules selected</span>
        <span className="pc-mod-links">
          <button type="button" onClick={() => setMany(catalog.map((m) => m.key), true)}>Select all</button>
          <button type="button" onClick={() => setMany(catalog.map((m) => m.key), false)}>Clear</button>
        </span>
      </div>
      {groups.map(([group, items]) => {
        const keys = items.map((m) => m.key);
        const all = keys.every((k) => selected.has(k));
        return (
          <fieldset key={group} className="pc-mod-group">
            <legend>
              {group}
              <button type="button" onClick={() => setMany(keys, !all)}>{all ? "Clear group" : "Select group"}</button>
            </legend>
            <div className="pc-mod-grid">
              {items.map((m) => (
                <label key={m.key} className={`pc-mod-item${selected.has(m.key) ? " on" : ""}`}>
                  <input type="checkbox" style={{ width: "auto", flexShrink: 0 }} checked={selected.has(m.key)} onChange={() => toggle(m.key)} />
                  <span><strong>{m.label}</strong><small>{m.description}</small></span>
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
      <p className="pc-mod-note">Dashboard and Settings are always included. Turning a module off hides it for every user of the hospital, including its Super Admin; its data is kept and returns when the module is turned back on.</p>
    </div>
  );
}
