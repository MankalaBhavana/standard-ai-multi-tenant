import { API_BASE } from "./constants";

export class PlatformApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Calls the platform admin API. Auth is the HttpOnly platform session cookie; credentials are never kept in JS. */
export async function platformFetch<T = any>(path: string, options: { method?: string; body?: unknown; background?: boolean } = {}): Promise<T> {
  const base = (API_BASE || "").replace(/\/+$/, "");
  const url = base.endsWith("/api") && path.startsWith("/api/") ? `${base.slice(0, -4)}${path}` : `${base}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method || "GET",
      headers: { "Content-Type": "application/json", ...(options.background ? { "X-Background-Refresh": "1" } : {}) },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: "include",
      cache: "no-store",
    });
  } catch {
    throw new PlatformApiError("Could not reach the server.", 0);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.detail;
    const message =
      payload.error || payload.message ||
      (typeof detail === "string" ? detail : detail?.message || detail?.error) ||
      "Request failed.";
    throw new PlatformApiError(message, response.status);
  }
  return payload as T;
}
