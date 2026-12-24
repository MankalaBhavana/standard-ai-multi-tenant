/** Percentage discount helpers shared by the consultation payment screens. */

/** Keeps a typed discount to a valid 0-100 percentage with at most two decimals ("" stays empty). */
export function cleanPercent(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, "");
  const [whole, ...rest] = cleaned.split(".");
  const joined = rest.length ? `${whole}.${rest.join("").slice(0, 2)}` : whole;
  if (joined === "" || joined === ".") return joined === "." ? "0." : "";
  return Number(joined) > 100 ? "100" : joined;
}

/** Discount amount and the payable amount after applying `percent` to `fee`, rounded to paise. */
export function applyPercentDiscount(fee: number | string | null | undefined, percent: number | string | null | undefined) {
  const gross = Number(fee) || 0;
  const pct = Math.min(100, Math.max(0, Number(percent) || 0));
  const discount = Math.round(gross * pct) / 100;
  return { gross, pct, discount, net: Math.round((gross - discount) * 100) / 100 };
}

export const formatRupees = (n: number) => `₹${n.toFixed(2).replace(/\.00$/, "")}`;

export type DiscountMode = "percent" | "flat";

/** Keeps a typed discount valid for the chosen mode: a 0-100 percentage, or a rupee amount with two decimals. */
export function cleanDiscount(raw: string, mode: DiscountMode): string {
  if (mode === "percent") return cleanPercent(raw);
  const [whole, ...rest] = raw.replace(/[^0-9.]/g, "").split(".");
  return rest.length ? `${whole || "0"}.${rest.join("").slice(0, 2)}` : whole;
}

/** Discount and payable amount for either mode. A flat discount never exceeds the fee. */
export function applyDiscount(fee: number | string | null | undefined, mode: DiscountMode, value: number | string | null | undefined) {
  if (mode === "percent") {
    const result = applyPercentDiscount(fee, value);
    return { ...result, label: `${result.pct}%` };
  }
  const gross = Number(fee) || 0;
  const discount = Math.round(Math.min(gross, Math.max(0, Number(value) || 0)) * 100) / 100;
  return { gross, pct: 0, discount, net: Math.round((gross - discount) * 100) / 100, label: formatRupees(discount) };
}
