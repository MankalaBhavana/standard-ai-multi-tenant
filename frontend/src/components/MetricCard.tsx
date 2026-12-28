import type { ReactNode } from "react";
import type { IconType } from "react-icons";

type Props = {
  tone: "blue" | "teal" | "amber" | "green";
  icon: IconType;
  label: string;
  value: ReactNode;
  sub: string;
  footer?: ReactNode;
  onClick: () => void;
};

/** One headline figure on the dashboard; clicking it opens the details behind it. */
export default function MetricCard({ tone, icon: Icon, label, value, sub, footer, onClick }: Props) {
  return (
    <button type="button" className={`hmc-card hmc-card--${tone}`} onClick={onClick}>
      <span className="hmc-head">
        <span>
          <span className="hmc-label">{label}</span>
          <span className="hmc-value">{value}</span>
          <span className="hmc-sub">{sub}</span>
        </span>
        <span className="hmc-icon" aria-hidden="true"><Icon /></span>
      </span>
      {footer && <span className="hmc-footer">{footer}</span>}
    </button>
  );
}
