import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "./api";
import { useLiveRefresh } from "./useLiveRefresh";

export type IpRequest = {
  admission_id: number;
  patient_id: string;
  patient_name: string;
  age: number | null;
  gender: string | null;
  phone: string | null;
  notes: string;
};

/** The note the server puts on the admission it opens when a patient is registered with visit type IP. */
const REGISTRATION_NOTE = "Inpatient registration";

/**
 * Patients registered as inpatients who are still waiting for admission, re-read while the tab is open.
 * `scope` identifies the login and hospital (null when this user has no IP Admission access);
 * `onNew` is called for registrations that arrive after the first read.
 */
export function useIpRequests(scope: string | null, onNew: (added: IpRequest[]) => void) {
  const [state, setState] = useState<{ scope: string | null; requests: IpRequest[] }>({ scope: null, requests: [] });
  const current = useRef(scope);
  current.current = scope;
  const seen = useRef<{ scope: string; ids: Set<number> } | null>(null);

  const refresh = useCallback(async () => {
    if (!scope) return;
    try {
      // background: polling must not keep an idle session signed in
      const res = await apiFetch<{ requests: IpRequest[] }>("/api/bed/requests", { background: true });
      if (current.current !== scope) return; // signed out or switched hospital while this was on its way
      const requests = (res.requests || []).filter((r) => r.notes === REGISTRATION_NOTE);
      const known = seen.current?.scope === scope ? seen.current.ids : null;
      const added = known ? requests.filter((r) => !known.has(r.admission_id)) : [];
      seen.current = { scope, ids: new Set([...(known || []), ...requests.map((r) => r.admission_id)]) };
      setState({ scope, requests });
      if (added.length) onNew(added);
    } catch {
      // the next read tries again
    }
  }, [scope, onNew]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useLiveRefresh(refresh);

  return { requests: state.scope === scope ? state.requests : [], refresh };
}
