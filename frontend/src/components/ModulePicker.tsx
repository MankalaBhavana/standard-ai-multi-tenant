import { useMemo } from "react";

export type ModuleInfo = { key: string; label: string; group: string; description: string; pages?: { key: string; label: string }[] };

type Props = {
  catalog: ModuleInfo[];
  /** Module keys, plus "!<page id>" for a screen switched off inside a module. */
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
};

type Item = { id: string; module: string; page?: string; label: string; description: string; group: string };

/** How many of the catalogue's modules a hospital's saved selection includes. */
export const countModules = (selection: string[]) => selection.filter((k) => !k.startsWith("!")).length;

/** Grouped checklist with one box per screen, for choosing what a hospital may use. */
export default function ModulePicker({ catalog, selected, onChange }: Props) {
  // A module made of several screens is listed screen by screen.
  const items = useMemo<Item[]>(
    () => catalog.flatMap((m) => (m.pages?.length
      ? m.pages.map((p) => ({ id: `${m.key}/${p.key}`, module: m.key, page: p.key, label: p.label, description: m.label, group: m.group }))
      : [{ id: m.key, module: m.key, label: m.label, description: m.description, group: m.group }])),
    [catalog],
  );
  const groups = useMemo(() => {
    const map = new Map<string, Item[]>();
    items.forEach((i) => map.set(i.group, [...(map.get(i.group) || []), i]));
    return [...map.entries()];
  }, [items]);

  const isOn = (i: Item) => selected.has(i.module) && !(i.page && selected.has(`!${i.page}`));
  const onCount = items.filter(isOn).length;

  const setMany = (changed: Item[], on: boolean) => {
    const ids = new Set(changed.map((i) => i.id));
    const checked = new Set(items.filter((i) => (ids.has(i.id) ? on : isOn(i))).map((i) => i.id));
    const next = new Set<string>();
    items.forEach((i) => {
      if (checked.has(i.id)) next.add(i.module);
    });
    // Screens left unticked inside a module that still has at least one ticked.
    items.forEach((i) => {
      if (i.page && !checked.has(i.id) && next.has(i.module)) next.add(`!${i.page}`);
    });
    onChange(next);
  };

  return (
    <div className="pc-mod">
      <div className="pc-mod-bar">
        <span><b>{onCount}</b> of {items.length} modules selected</span>
        <span className="pc-mod-links">
          <button type="button" onClick={() => setMany(items, true)}>Select all</button>
          <button type="button" onClick={() => setMany(items, false)}>Clear</button>
        </span>
      </div>
      {groups.map(([group, list]) => {
        const all = list.every(isOn);
        return (
          <fieldset key={group} className="pc-mod-group">
            <legend>
              {group}
              <button type="button" onClick={() => setMany(list, !all)}>{all ? "Clear group" : "Select group"}</button>
            </legend>
            <div className="pc-mod-grid">
              {list.map((i) => (
                <label key={i.id} className={`pc-mod-item${isOn(i) ? " on" : ""}`}>
                  <input type="checkbox" style={{ width: "auto", flexShrink: 0 }} checked={isOn(i)} onChange={() => setMany([i], !isOn(i))} />
                  <span><strong>{i.label}</strong><small>{i.description}</small></span>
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
