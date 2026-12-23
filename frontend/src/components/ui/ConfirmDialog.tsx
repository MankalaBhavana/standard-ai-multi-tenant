import { Fragment } from "react";
import Modal from "./Modal";
import Button from "./Button";

type Props = {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  description?: string;
  /** Label / value rows showing what is about to be saved; empty values show as "-". */
  details?: [string, string | number | null | undefined][];
  confirmLabel?: string;
  cancelLabel?: string;
  loading?: boolean;
  confirmVariant?: "primary" | "destructive";
};

export default function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  details,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  loading = false,
  confirmVariant = "destructive",
}: Props) {
  return (
    <Modal open={open} onClose={loading ? () => {} : onClose} title={title} description={description} className="ui-modal-compact">
      {details && (
        <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "8px 20px", margin: "0 0 16px" }}>
          {details.map(([label, value]) => (
            <Fragment key={label}>
              <dt className="muted">{label}</dt>
              <dd style={{ margin: 0, fontWeight: 600, overflowWrap: "anywhere" }}>{value === null || value === undefined || value === "" ? "-" : value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      <div className="ui-modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={loading}>
          {cancelLabel}
        </Button>
        <Button variant={confirmVariant} onClick={() => void onConfirm()} disabled={loading}>
          {loading ? "Please wait..." : confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
