import { API_BASE } from "./constants";

export class PatientApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function urlFor(path: string): string {
  const base = (API_BASE || "").replace(/\/+$/, "");
  return base.endsWith("/api") && path.startsWith("/api/") ? `${base.slice(0, -4)}${path}` : `${base}${path}`;
}

async function errorFrom(response: Response): Promise<PatientApiError> {
  const payload = await response.json().catch(() => ({}));
  const detail = payload.detail;
  const message = payload.error || payload.message || (typeof detail === "string" ? detail : detail?.message || detail?.error) || "Request failed.";
  return new PatientApiError(message, response.status);
}

/** Calls the patient portal API. Auth is the HttpOnly patient cookie; no credentials or tokens are kept in JS storage. */
export async function patientFetch<T = any>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(urlFor(`/api/patient-portal${path}`), {
      method: options.method || "GET",
      headers: { "Content-Type": "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: "include",
      cache: "no-store",
    });
  } catch {
    throw new PatientApiError("Could not reach the server.", 0);
  }
  if (!response.ok) throw await errorFrom(response);
  return (await response.json().catch(() => ({}))) as T;
}

/** Downloads a PDF through the authenticated API (the file is never reachable by a public URL). */
export async function patientDownload(path: string, filename: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(urlFor(`/api/patient-portal${path}`), { credentials: "include", cache: "no-store" });
  } catch {
    throw new PatientApiError("Could not reach the server.", 0);
  }
  if (!response.ok) throw await errorFrom(response);
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
}
