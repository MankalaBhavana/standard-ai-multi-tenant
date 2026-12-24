import type { DiscountMode } from "../lib/discount";

/** Switches a bill's discount between a percentage and a flat rupee amount. */
export default function DiscountToggle({ mode, onChange }: { mode: DiscountMode; onChange: (mode: DiscountMode) => void }) {
  return (
    <span className="lab-ob-segment discount-toggle" role="group" aria-label="Discount type">
      <button type="button" className={mode === "percent" ? "active" : ""} aria-pressed={mode === "percent"} onClick={() => mode !== "percent" && onChange("percent")}>%</button>
      <button type="button" className={mode === "flat" ? "active" : ""} aria-pressed={mode === "flat"} onClick={() => mode !== "flat" && onChange("flat")}>₹ Flat</button>
    </span>
  );
}
