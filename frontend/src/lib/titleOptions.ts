import { useEffect, useState } from "react";
import { apiFetch } from "./api";

/** A patient name title (Mr, Mrs, Dr ...) and the gender it implies; the hospital manages the list in Master Setup. */
export type TitleOption = { label: string; gender: "" | "Male" | "Female" };

export const DEFAULT_TITLES: TitleOption[] = [
  { label: "Mr", gender: "Male" },
  { label: "Mrs", gender: "Female" },
  { label: "Ms", gender: "Female" },
];

const CHANGED = "hospai:titles-changed";
/** Tell every open form that the hospital's title list was just saved. */
export function announceTitles(titles: TitleOption[]): void {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: titles }));
}

export function useTitleOptions(): TitleOption[] {
  const [titles, setTitles] = useState<TitleOption[]>(DEFAULT_TITLES);
  useEffect(() => {
    const onChanged = (e: Event) => setTitles((e as CustomEvent<TitleOption[]>).detail || DEFAULT_TITLES);
    window.addEventListener(CHANGED, onChanged);
    return () => window.removeEventListener(CHANGED, onChanged);
  }, []);
  useEffect(() => {
    let live = true;
    apiFetch<{ titles?: TitleOption[] }>("/api/master-setup/titles")
      .then((r) => { if (live && Array.isArray(r.titles)) setTitles(r.titles); })
      .catch(() => { /* keep the defaults */ });
    return () => { live = false; };
  }, []);
  return titles;
}

/** Split a stored name like "Dr. Asha" into its title and the plain name, using the hospital's title list. */
export function splitTitleFrom(name: string, titles: TitleOption[]): { title: string; rest: string } {
  const text = String(name || "").trim();
  const sorted = [...titles, ...DEFAULT_TITLES].map((t) => t.label).sort((a, b) => b.length - a.length);
  for (const label of sorted) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = text.match(new RegExp(`^${escaped}\\.?\\s+(.*)$`, "i"));
    if (m) {
      const canonical = titles.find((t) => t.label.toLowerCase() === label.toLowerCase())?.label || DEFAULT_TITLES.find((t) => t.label.toLowerCase() === label.toLowerCase())?.label || label;
      return { title: canonical, rest: m[1] };
    }
  }
  return { title: "", rest: text };
}

/** The options to offer: the configured list, plus the title already on a record if it was since removed. */
export function titleChoices(titles: TitleOption[], current: string): TitleOption[] {
  return current && !titles.some((t) => t.label === current) ? [...titles, { label: current, gender: "" }] : titles;
}
