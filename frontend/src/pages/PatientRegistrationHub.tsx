import { useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Button } from "../components/ui";
import type { Notice } from "../types";
import ServiceBillingPage from "./ServiceBillingPage";

type Props = {
  setNotice: Dispatch<SetStateAction<Notice | null>>;
  canBill: boolean;
  children: ReactNode; // the Patient Registration page
};

/** Patient Registration plus Service Billing behind two buttons. Both stay mounted so a half-filled registration survives a switch. */
export default function PatientRegistrationHub({ setNotice, canBill, children }: Props) {
  const [tab, setTab] = useState<"registration" | "billing">("registration");
  return (
    <section className="module-page">
      <div className="module-inline-actions" style={{ marginTop: 16, marginBottom: 14, alignItems: "stretch", gap: 10 }} role="tablist" aria-label="Patient registration">
        <Button type="button" style={{ width: 210 }} role="tab" aria-selected={tab === "registration"} variant={tab === "registration" ? "primary" : "secondary"} onClick={() => setTab("registration")}>Patient Registration</Button>
        <Button type="button" style={{ width: 210 }} role="tab" aria-selected={tab === "billing"} variant={tab === "billing" ? "primary" : "secondary"} onClick={() => setTab("billing")}>Service Billing</Button>
      </div>
      <div style={{ display: tab === "registration" ? "block" : "none" }}>{children}</div>
      {tab === "billing" ? <ServiceBillingPage setNotice={setNotice} canEdit={canBill} /> : null}
    </section>
  );
}
