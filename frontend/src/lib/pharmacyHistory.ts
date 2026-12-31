export type HistoryRow = (string | number)[];

/** Pharmacy history shows each purchase once: the same medicine issued more than once on a day, at the same price
 *  and on the same bill, is one line with the quantities and money added up. No total rows, which read as a second payment. */
export function mergePharmacyRows(columns: string[], rows: HistoryRow[]): HistoryRow[] {
  const summed = columns.map((c) => /^(qty|amount|gst|total)/i.test(c));
  const merged = new Map<string, HistoryRow>();
  for (const row of rows) {
    // The first column is the date and time: only the day has to match.
    const key = JSON.stringify(row.map((v, i) => (summed[i] ? null : i === 0 ? String(v).slice(0, 10) : v)));
    const first = merged.get(key);
    if (!first) merged.set(key, [...row]);
    else row.forEach((v, i) => { if (summed[i] && typeof v === "number") first[i] = Math.round((Number(first[i]) + v) * 100) / 100; });
  }
  return [...merged.values()];
}
