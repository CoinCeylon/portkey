/**
 * Typed client for apps/backend (/api/v1/*).
 * Uses same-origin proxy configured in next.config.ts so Strict session cookies and CSRF tokens work cleanly.
 */

export type BackendPortal = "consumer" | "organiser" | "scanner";
export type BackendStaffRole = "scanner" | "registration";
export type BackendVisibility = "draft" | "listed";

export type BackendAccount = {
  id: string;
  email: string;
  portals: {
    consumer: boolean;
    organiser: boolean;
    scanner: boolean;
  };
};

export type BackendAuthResponse = {
  account: BackendAccount;
  csrfToken: string;
};

export type BackendTier = {
  id: string;
  name: string;
  priceLovelace: number;
  supply: number;
  studentOnly: boolean;
};

export type BackendEvent = {
  id: string;
  title: string;
  description: string;
  venue: string;
  city: string;
  category: "Campus" | "Concerts";
  startsAt: string;
  endsAt: string;
  timeZone: string;
  visibility: BackendVisibility;
  chainStatus: "unregistered";
  resaleCapBps: number;
  royaltyBps: number;
  studentClaimLimit: number;
  tiers: BackendTier[];
};

export type BackendStaffRow = {
  userId: string;
  email: string;
  role: BackendStaffRole;
  gate: string | null;
};

export type BackendInvitation = {
  id: string;
  email: string;
  role: BackendStaffRole;
  gate: string | null;
  expiresAt: string;
  status: "accepted" | "revoked" | "expired" | "pending" | "sending";
};

export type BackendScannerEvent = {
  id: string;
  title: string;
  venue: string;
  city: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  authorisedAs: "owner" | "scanner";
  gate: string | null;
};

export class ApiClientError extends Error {
  code: string;
  status: number;
  retryAfterSeconds?: number;

  constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

let csrfTokenCache: string | null = null;

export function setCsrfToken(token: string | null) {
  csrfTokenCache = token;
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (method !== "GET" && method !== "HEAD" && csrfTokenCache) {
    headers.set("X-CSRF-Token", csrfTokenCache);
  }

  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers,
    credentials: "same-origin",
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* non-JSON body */
    }
  }

  if (!res.ok) {
    const errObj = (json.error ?? json) as { code?: string; message?: string; retryAfterSeconds?: number };
    throw new ApiClientError(
      res.status,
      errObj.code ?? "API_ERROR",
      errObj.message ?? `Request failed (${res.status})`,
      errObj.retryAfterSeconds,
    );
  }

  return json as T;
}

export async function checkBackendHealth(): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1200);
    const res = await fetch("/api/v1/health", { signal: controller.signal, credentials: "same-origin" });
    window.clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchMe(): Promise<BackendAuthResponse | null> {
  try {
    const data = await apiFetch<BackendAuthResponse>("/auth/me");
    setCsrfToken(data.csrfToken);
    return data;
  } catch {
    return null;
  }
}

export async function requestOtp(email: string, portal: BackendPortal): Promise<void> {
  await apiFetch<{ status: string }>("/auth/otp/request", {
    method: "POST",
    body: JSON.stringify({ email, portal }),
  });
}

export async function verifyOtp(email: string, code: string, portal: BackendPortal): Promise<BackendAuthResponse> {
  const data = await apiFetch<BackendAuthResponse>("/auth/otp/verify", {
    method: "POST",
    body: JSON.stringify({ email, code, portal }),
  });
  setCsrfToken(data.csrfToken);
  return data;
}

export async function logoutApi(): Promise<void> {
  try {
    await apiFetch<void>("/auth/logout", { method: "POST" });
  } finally {
    setCsrfToken(null);
  }
}

export async function getOrganiserProfile(): Promise<{ displayName: string } | null> {
  try {
    return await apiFetch<{ displayName: string }>("/organiser/profile");
  } catch {
    return null;
  }
}

export async function putOrganiserProfile(displayName: string): Promise<{ displayName: string }> {
  return apiFetch<{ displayName: string }>("/organiser/profile", {
    method: "PUT",
    body: JSON.stringify({ displayName }),
  });
}

export async function listApiEvents(scope: "public" | "owned" = "public"): Promise<BackendEvent[]> {
  const data = await apiFetch<{ events: BackendEvent[] }>(`/events?scope=${scope}`);
  return data.events;
}

export async function createApiEvent(input: {
  title: string;
  description: string;
  venue: string;
  city: string;
  category: "Campus" | "Concerts";
  startsAt: string;
  endsAt: string;
  timeZone: string;
  resaleCapBps: number;
  royaltyBps: number;
  tiers: Array<{ name: string; priceLovelace: number; supply: number; studentOnly: boolean }>;
}): Promise<BackendEvent> {
  return apiFetch<BackendEvent>("/events", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function patchApiEvent(
  eventId: string,
  patch: Partial<{
    title: string;
    description: string;
    venue: string;
    city: string;
    visibility: BackendVisibility;
    resaleCapBps: number;
    royaltyBps: number;
  }>,
): Promise<BackendEvent> {
  return apiFetch<BackendEvent>(`/events/${eventId}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteApiDraft(eventId: string): Promise<void> {
  await apiFetch<void>(`/events/${eventId}`, { method: "DELETE" });
}

export async function listApiStaff(eventId: string): Promise<BackendStaffRow[]> {
  const data = await apiFetch<{ staff: BackendStaffRow[] }>(`/events/${eventId}/staff`);
  return data.staff;
}

export async function revokeApiStaff(eventId: string, userId: string, role: BackendStaffRole): Promise<void> {
  await apiFetch<void>(`/events/${eventId}/staff/${userId}/${role}`, { method: "DELETE" });
}

export async function listApiInvitations(eventId: string): Promise<BackendInvitation[]> {
  const data = await apiFetch<{ invitations: BackendInvitation[] }>(`/events/${eventId}/invitations`);
  return data.invitations;
}

export async function createApiInvitation(
  eventId: string,
  input: { email: string; role: BackendStaffRole; gate?: string },
): Promise<BackendInvitation> {
  return apiFetch<BackendInvitation>(`/events/${eventId}/invitations`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function revokeApiInvitation(eventId: string, invitationId: string): Promise<void> {
  await apiFetch<void>(`/events/${eventId}/invitations/${invitationId}`, { method: "DELETE" });
}

export async function acceptApiInvitation(
  token: string,
): Promise<{ eventId: string; userId: string; role: BackendStaffRole; gate: string | null }> {
  return apiFetch<{ eventId: string; userId: string; role: BackendStaffRole; gate: string | null }>(
    "/invitations/accept",
    {
      method: "POST",
      body: JSON.stringify({ token }),
    },
  );
}

export async function listApiScannerEvents(): Promise<BackendScannerEvent[]> {
  const data = await apiFetch<{ events: BackendScannerEvent[] }>("/scanner/events");
  return data.events;
}
