/**
 * Typed client for apps/backend (/api/v1/*).
 * Uses same-origin proxy configured in next.config.ts so Strict session cookies and CSRF tokens work cleanly.
 */

import type { EventRegistrationProgress } from "@shared/event-registration.ts";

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
  admissionOpensAt?: string;
  endsAt: string;
  timeZone: string;
  visibility: BackendVisibility;
  chainStatus: ChainRegistrationStatus["state"];
  settingsFrozen: boolean;
  poster: string;
  doorsNote: string;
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

async function apiRequest<T>(path: string, init: RequestInit = {},
  acceptError?: (status: number, body: Record<string, unknown>) => boolean,
): Promise<{ data: T; status: number; retryAfterMs?: number }> {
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

  const retryAfter = res.headers.get("Retry-After");
  const delay = retryAfter && (/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now());
  const retryAfterMs = typeof delay === "number" && Number.isFinite(delay) ? Math.max(0, delay) : undefined;
  if (res.status === 204) {
    return { data: undefined as T, status: res.status, retryAfterMs };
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

  if (!res.ok && !acceptError?.(res.status, json)) {
    const errObj = (json.error ?? json) as { code?: string; message?: string; retryAfterSeconds?: number };
    throw new ApiClientError(
      res.status,
      errObj.code ?? "API_ERROR",
      errObj.message ?? `Request failed (${res.status})`,
      retryAfterMs === undefined ? errObj.retryAfterSeconds : retryAfterMs / 1000,
    );
  }

  return { data: json as T, status: res.status, retryAfterMs };
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  return (await apiRequest<T>(path, init)).data;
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
  const events: BackendEvent[] = [];
  const limit = 50;
  for (let offset = 0; ; offset += limit) {
    const page = await apiFetch<{ events: BackendEvent[] }>(`/events?scope=${scope}&limit=${limit}&offset=${offset}`);
    events.push(...page.events);
    if (page.events.length < limit) return events;
  }
}

export function getApiEvent(id: string) {
  return apiFetch<BackendEvent>(`/events/${id}`);
}

export type EventFields = Omit<BackendEvent, "id" | "chainStatus" | "settingsFrozen" | "admissionOpensAt" | "studentClaimLimit" | "visibility" | "tiers"> & {
  tiers: Array<Omit<BackendTier, "id"> & { id?: string }>;
};

export async function createApiEvent(input: EventFields): Promise<BackendEvent> {
  return apiFetch<BackendEvent>("/events", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function patchApiEvent(
  eventId: string,
  patch: Partial<EventFields & { visibility: BackendVisibility }>,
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

export function getScannerAssignmentsApi(signal?: AbortSignal) {
  return apiFetch<{ accountId: string; events: BackendScannerEvent[]; redemptionEnabled?: boolean }>(
    "/scanner/events", { signal, cache: "no-store" });
}

/* ───────── Midnight Eligibility, Purchases & Cardano Preprod API ───────── */

import type {
  CardanoPublicConfig,
  CardanoTransactionStatus,
  ChainResaleListingView,
  ChainTicketView,
  EventRegistryData,
} from "@shared/cardano.ts";
import type { SignedPurchaseAuthorizationV1 } from "@shared/purchase-permit.ts";
import type { GateCheckInConflict, GateCheckInInfo } from "@shared/gate-checkin.ts";
import type { GateSessionInfo } from "@shared/gate-session.ts";
import type { CardanoDataSignature, CardanoWalletChallenge } from "@shared/wallet-signature.ts";

export type StudentCredentialStatus = {
  state: "unverified" | "pending_registration" | "submitted" | "confirmed" | "retryable_failure" | "terminal_failure";
  deployment?: string;
  txId?: string | null;
  confirmedBlockHash?: string | null;
  confirmedBlockHeight?: number | null;
};

export async function requestStudentVerificationApi(email: string, commitment: string): Promise<void> {
  await apiFetch("/students/verification/request", {
    method: "POST",
    body: JSON.stringify({ email, commitment }),
  });
}

export async function verifyStudentOtpApi(
  email: string,
  commitment: string,
  code: string,
): Promise<StudentCredentialStatus> {
  return apiFetch<StudentCredentialStatus>("/students/verification/verify", {
    method: "POST",
    body: JSON.stringify({ email, commitment, code }),
  });
}

export function getStudentCredentialApi(signal?: AbortSignal): Promise<StudentCredentialStatus> {
  const deadline = AbortSignal.timeout(5000);
  return apiFetch<StudentCredentialStatus>("/students/credential", {
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    cache: "no-store",
  });
}

export function retryStudentCredentialApi() {
  return apiFetch<StudentCredentialStatus>("/students/credential/retry", { method: "POST", body: "{}" });
}

export type MidnightSource = {
  sourceNetwork: string;
  sourceGenesisHash: string;
  sourceContractAddress: string;
};

export type ChainRegistrationStatus = {
  eventId: string;
  state: "unregistered" | "pending" | "unavailable" | "conflict" | "registered";
  source: MidnightSource | null;
  finalizedBlock?: { height: number; hash: string } | null;
};

export async function getEventChainRegistrationApi(eventId: string): Promise<ChainRegistrationStatus | null> {
  try {
    return await apiFetch<ChainRegistrationStatus>(`/events/${eventId}/chain-registration`);
  } catch {
    return null;
  }
}

const registrationPath = (id: string) => `/events/${encodeURIComponent(id)}/registration`;

export function getRegistrationProgressApi(id: string, signal?: AbortSignal) {
  return apiFetch<EventRegistrationProgress | null>(registrationPath(id), { cache: "no-store", signal });
}

export function requestRegistrationChallengeApi(id: string, addressHex: string) {
  return apiFetch<CardanoWalletChallenge>(registrationPath(id) + "/challenge", {
    method: "POST", body: JSON.stringify({ addressHex }),
  });
}

export function registerEventApi(id: string, proof: CardanoDataSignature & { challengeId: string }) {
  return apiFetch<EventRegistrationProgress>(registrationPath(id), { method: "POST", body: JSON.stringify(proof) });
}

export function retryRegistrationApi(id: string) {
  return apiFetch<EventRegistrationProgress>(registrationPath(id) + "/retry", { method: "POST", body: "{}" });
}

export type PurchaseReadiness = {
  eventId: string;
  tierId: string;
  studentOnly: boolean;
  registrationState: string;
  purchaseReady: boolean;
  reason: string | null;
};

export async function getPurchaseReadinessApi(eventId: string, tierId: string): Promise<PurchaseReadiness> {
  return apiFetch<PurchaseReadiness>(`/events/${eventId}/tiers/${tierId}/purchase-readiness`);
}

export type AuthorizedPurchase = SignedPurchaseAuthorizationV1 & { state: "authorized" };
type PendingPurchaseCode = "PERMIT_NOT_FINALIZED" | "AUTHORIZATION_NOT_ISSUED";
export type PurchaseApiResult<T> =
  | { state: "ready"; data: T }
  | { state: "pending"; code: PendingPurchaseCode; retryAfterMs?: number };

async function purchaseRequest<T>(path: string, init: RequestInit): Promise<PurchaseApiResult<T>> {
  const response = await apiRequest<{ state?: string; code?: string }>(path, init);
  if (response.status === 200) return { state: "ready", data: response.data as T };
  const { state, code } = response.data;
  if (response.status === 202 && state === "pending" && (code === "PERMIT_NOT_FINALIZED" || code === "AUTHORIZATION_NOT_ISSUED")) {
    return { state, code, retryAfterMs: response.retryAfterMs };
  }
  throw new ApiClientError(response.status, "INVALID_PURCHASE_RESPONSE", "Unexpected purchase API response.");
}

export function requestPurchaseChallengeApi(
  eventId: string,
  tierId: string,
  permitId: string,
  addressHex: string,
  signal?: AbortSignal,
): Promise<PurchaseApiResult<CardanoWalletChallenge>> {
  return purchaseRequest<CardanoWalletChallenge>(
    `/events/${eventId}/tiers/${tierId}/purchase-authorizations/challenge`,
    {
      method: "POST",
      signal,
      body: JSON.stringify({ permitId, addressHex }),
    },
  );
}

export function authorizePurchaseApi(
  eventId: string,
  tierId: string,
  input: { permitId: string; challengeId: string } & CardanoDataSignature,
  signal?: AbortSignal,
): Promise<PurchaseApiResult<AuthorizedPurchase>> {
  return purchaseRequest<AuthorizedPurchase>(`/events/${eventId}/tiers/${tierId}/purchase-authorizations`, {
    method: "POST",
    signal,
    body: JSON.stringify(input),
  });
}

export function recoverPurchaseApi(eventId: string, tierId: string, permitId: string, signal?: AbortSignal) {
  return purchaseRequest<AuthorizedPurchase>(`/events/${eventId}/tiers/${tierId}/purchase-authorizations/${permitId}`, { signal });
}

function gateCheckInPath(eventId: string) {
  return `/events/${encodeURIComponent(eventId)}/check-ins`;
}

export async function reserveGateCheckInApi(eventId: string, qr: string, gate: string | null, signal?: AbortSignal) {
  const { data, status } = await apiRequest<GateCheckInInfo | GateCheckInConflict>(gateCheckInPath(eventId), {
    method: "POST", body: JSON.stringify(gate === null ? { qr } : { qr, gate }), signal, cache: "no-store",
  }, (status, body) => status === 409 && body?.state === "reservation_exists");
  if (status === 202 && data?.state === "pending_redemption") return { kind: "reserved", reservation: data } as const;
  if (status === 409 && data?.state === "reservation_exists") {
    return { kind: "duplicate", reservation: data.reservation } as const;
  }
  throw new ApiClientError(502, "INVALID_CHECK_IN_RESPONSE", "The backend did not report the outcome of the reservation.");
}

export function getGateCheckInApi(eventId: string, checkInId: string, signal?: AbortSignal) {
  return apiFetch<GateCheckInInfo>(`${gateCheckInPath(eventId)}/${encodeURIComponent(checkInId)}`, { signal, cache: "no-store" });
}

function gateSessionPath(eventId: string) {
  return `/events/${encodeURIComponent(eventId)}/gate-sessions`;
}

export function requestGateSessionChallengeApi(
  eventId: string, input: { policyId: string; assetNameHex: string; addressHex: string; temporaryPublicKey: string }, signal?: AbortSignal,
) {
  return apiFetch<CardanoWalletChallenge>(`${gateSessionPath(eventId)}/challenge`, {
    method: "POST", body: JSON.stringify(input), signal, cache: "no-store",
  });
}

export async function activateGateSessionApi(
  eventId: string, input: { challengeId: string } & CardanoDataSignature, signal?: AbortSignal,
) {
  const reply = await apiRequest<GateSessionInfo>(gateSessionPath(eventId), {
    method: "POST", body: JSON.stringify(input), signal, cache: "no-store",
  });
  if (reply.status !== 201) throw new Error("The backend did not activate the gate session.");
  return reply.data;
}

export function getGateSessionApi(eventId: string, gateSessionId: string, signal?: AbortSignal) {
  return apiFetch<GateSessionInfo>(`${gateSessionPath(eventId)}/${encodeURIComponent(gateSessionId)}`, { signal, cache: "no-store" });
}

export function revokeGateSessionApi(eventId: string, gateSessionId: string, signal?: AbortSignal) {
  return apiFetch<void>(`${gateSessionPath(eventId)}/${encodeURIComponent(gateSessionId)}`, { method: "DELETE", signal });
}

export async function getCardanoConfigApi(): Promise<CardanoPublicConfig | null> {
  try {
    return await apiFetch<CardanoPublicConfig>("/cardano/config");
  } catch {
    return null;
  }
}

export type CardanoRegistryView = {
  eventId: string;
  state: "unregistered" | "submitted" | "confirmed" | "unavailable" | "uncertain" | "conflict";
  registered: boolean;
  txHash: string | null;
  local: {
    policyId: string;
    scriptAddress: string;
    organizerPkh: string;
    organizerAddressHex: string | null;
    txHash: string;
    explorerUrl: string;
    createdAt: number;
  } | null;
  onChain: {
    txHash: string;
    outputIndex: number;
    lovelace: string;
    beaconUnit: string;
    datum: EventRegistryData;
  } | null;
};

export async function getCardanoRegistryApi(eventId: string): Promise<CardanoRegistryView | null> {
  try {
    return await apiFetch<CardanoRegistryView>(`/cardano/events/${eventId}/registry`, {
      signal: AbortSignal.timeout(13_000),
      cache: "no-store",
    });
  } catch {
    return null;
  }
}

export async function getCardanoTicketsApi(walletAddress: string): Promise<ChainTicketView[]> {
  try {
    const res = await apiFetch<{ tickets: ChainTicketView[] }>(
      `/cardano/tickets?walletAddress=${encodeURIComponent(walletAddress)}`,
    );
    return res.tickets;
  } catch {
    return [];
  }
}

export async function getCardanoResalesApi(eventId?: string): Promise<ChainResaleListingView[]> {
  try {
    const q = eventId ? `?eventId=${encodeURIComponent(eventId)}` : "";
    const res = await apiFetch<{ listings: ChainResaleListingView[] }>(`/cardano/resales${q}`, {
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    return res.listings;
  } catch {
    return [];
  }
}

export async function submitCardanoTxApi(txHex: string): Promise<{ txHash: string; explorerUrl: string }> {
  return apiFetch("/cardano/submit", {
    method: "POST",
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ txHex }),
  });
}

export function getCardanoTxStatusApi(txHash: string, signal?: AbortSignal): Promise<CardanoTransactionStatus> {
  const deadline = AbortSignal.timeout(5000);
  return apiFetch(`/cardano/tx/${txHash}`, {
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    cache: "no-store",
  });
}
