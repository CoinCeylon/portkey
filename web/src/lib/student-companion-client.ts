import {
  bytesToLowerHex,
  locatePurchasePermitHex,
  lowerHexToBytes,
} from "../../../packages/sdk/student-identity.ts";
import type { EventRegistryData } from "../../../packages/shared-types/cardano.ts";
import {
  COMPANION_APPROVAL_MS,
  COMPANION_GRANT_MS,
  DEFAULT_STUDENT_COMPANION_URL,
  type CompanionGrant,
  type StudentCompanionErrorCode,
  type StudentCompanionErrorResponse,
  type StudentCompanionHealthResponse,
  type StudentPermitClaimResponse,
  type StudentPermitLocateResponse,
} from "../../../packages/shared-types/student-companion.ts";
import type { MidnightSource } from "./api.ts";
import type { StoredStudentIdentityV1 } from "./student-identity.ts";

const PAIRING_STORAGE_KEY = "portkey:student-companion:v2";
const localRequest = { cache: "no-store", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer" } as const;
const PERMIT_STORAGE_PREFIX = "portkey:student-permit:v1:";
const hex32Pattern = /^[0-9a-f]{64}$/;
const hex28Pattern = /^[0-9a-f]{56}$/;

export type CompanionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type StudentCompanionPairing = {
  url: string;
  token: string;
  accountId: string;
  instanceId: string;
  expiresAt: number;
};

export type SavedStudentPermit = {
  permitId: string;
  tierId: string;
  buyerPkh: string;
  sourceGenesisHash: string;
  sourceContractAddress: string;
  state: "claiming" | "finalized";
  updatedAt: number;
};

type PairingProblem = "offline" | "unavailable" | "declined" | "busy" | "unauthorized";

export class StudentCompanionPairingRequiredError extends Error {
  readonly reason: PairingProblem;
  readonly companionUrl: string;

  constructor(
    reason: PairingProblem,
    companionUrl: string,
    message: string,
  ) {
    super(message);
    this.name = "StudentCompanionPairingRequiredError";
    this.reason = reason;
    this.companionUrl = companionUrl;
  }
}

export class StudentCompanionActionError extends Error {
  readonly code: StudentCompanionErrorCode | "NETWORK_ERROR";
  readonly status: number;

  constructor(status: number, code: StudentCompanionErrorCode | "NETWORK_ERROR", message: string) {
    super(message);
    this.name = "StudentCompanionActionError";
    this.status = status;
    this.code = code;
  }
}

export function assertLoopbackCompanionUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("Local student companion must be an HTTP loopback URL on 127.0.0.1.");
  }
  return parsed.origin;
}

export function clearCompanionPairing(storage: Pick<Storage, "removeItem">) {
  storage.removeItem(PAIRING_STORAGE_KEY);
}

function savedPairing(
  storage: CompanionStorage, accountId: string, url: string, instanceId: string,
): StudentCompanionPairing | null {
  const raw = storage.getItem(PAIRING_STORAGE_KEY);
  if (!raw) return null;
  try {
    const record = JSON.parse(raw) as StudentCompanionPairing;
    if (record?.accountId === accountId && record.url === url && record.instanceId === instanceId &&
        typeof record.token === "string" && hex32Pattern.test(record.token) &&
        Number.isSafeInteger(record.expiresAt) && record.expiresAt > Date.now()) return record;
  } catch {
    // An invalid browser grant must go through desktop approval again.
  }
  clearCompanionPairing(storage);
  return null;
}

type DeviceApproval = {
  sessionStorage: CompanionStorage;
  signal: AbortSignal;
  onPrompt: (match: string) => void;
  onApproved: () => Promise<void>;
};

async function connectStudentCompanion(
  accountId: string, url: string, approval: DeviceApproval, fetchFn: typeof fetch,
): Promise<StudentCompanionPairing> {
  const { signal, sessionStorage, onPrompt, onApproved } = approval;
  signal.throwIfAborted();
  const health = await checkStudentCompanionHealth(url, fetchFn);
  signal.throwIfAborted();
  if (!health) {
    throw new StudentCompanionPairingRequiredError("offline", url,
      "Open Portkey Student on this computer and allow local network access if your browser asks. If you’re at the demo, ask the event team for help.");
  }
  const instanceId = health.approvalInstanceId;
  if (!health.configured || !health.originAllowed || !instanceId || !hex32Pattern.test(instanceId)) {
    throw new StudentCompanionPairingRequiredError("unavailable", url,
      "This device isn’t set up for student tickets. Ask the event team to update or start Portkey Student here.");
  }
  const saved = savedPairing(sessionStorage, accountId, url, instanceId);
  if (saved) return saved;

  // The request contains a digest of a fresh random token, never a student key,
  // wallet address or long-lived companion credential.
  const token = bytesToLowerHex(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const challenge = bytesToLowerHex(new Uint8Array(digest));
  signal.throwIfAborted();
  onPrompt(challenge.slice(0, 6).toUpperCase());
  // Windows and WSL can disagree on wall time. Start the browser timer before
  // sending the request so it cannot extend the companion's authoritative TTL.
  const requestedAt = Date.now();
  let response: Response;
  let grant: Partial<CompanionGrant> | null;
  try {
    response = await fetchFn(`${url}/v1/pair`, {
      ...localRequest,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instanceId, challenge }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(COMPANION_APPROVAL_MS + 5_000)]),
    });
    grant = await response.json();
  } catch {
    signal.throwIfAborted();
    throw new StudentCompanionPairingRequiredError("offline", url,
      "Portkey Student didn’t respond. Check that it’s running on this computer and try again.");
  }
  signal.throwIfAborted();
  if (response.status === 403) {
    throw new StudentCompanionPairingRequiredError("declined", url,
      "Device approval was cancelled or timed out. Try again when you’re ready.");
  }
  if (response.status === 429) {
    throw new StudentCompanionPairingRequiredError("busy", url,
      "Check for an open Portkey Student window. Close it and try again in a minute.");
  }
  if (!response.ok || grant?.instanceId !== instanceId || grant.challenge !== challenge ||
      typeof grant.validForMs !== "number" || !Number.isSafeInteger(grant.validForMs) ||
      grant.validForMs <= 0 || grant.validForMs > COMPANION_GRANT_MS) {
    throw new StudentCompanionPairingRequiredError("unavailable", url,
      "Portkey Student couldn’t confirm approval. Ask the event team to check this device.");
  }
  await onApproved();
  signal.throwIfAborted();
  const pairing = { url, token, accountId, instanceId, expiresAt: requestedAt + grant.validForMs };
  sessionStorage.setItem(PAIRING_STORAGE_KEY, JSON.stringify(pairing));
  return pairing;
}

function permitStorageKey(scope: { accountId: string; sourceContractAddress: string; eventId: string }): string {
  return `${PERMIT_STORAGE_PREFIX}${scope.accountId}:${scope.sourceContractAddress}:${scope.eventId}`;
}

export function readSavedStudentPermit(
  storage: Pick<Storage, "getItem">,
  scope: { accountId: string; sourceContractAddress: string; eventId: string },
): SavedStudentPermit | null {
  const raw = storage.getItem(permitStorageKey(scope));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SavedStudentPermit> | null;
    if (
      !parsed ||
      typeof parsed.permitId !== "string" ||
      !hex32Pattern.test(parsed.permitId) ||
      typeof parsed.tierId !== "string" ||
      typeof parsed.buyerPkh !== "string" ||
      !hex28Pattern.test(parsed.buyerPkh) ||
      typeof parsed.sourceGenesisHash !== "string" ||
      !hex32Pattern.test(parsed.sourceGenesisHash) ||
      parsed.sourceContractAddress !== scope.sourceContractAddress ||
      (parsed.state !== "claiming" && parsed.state !== "finalized") ||
      typeof parsed.updatedAt !== "number"
    ) {
      return null;
    }
    return parsed as SavedStudentPermit;
  } catch {
    return null;
  }
}

export function saveStudentPermitState(
  storage: Pick<Storage, "setItem">,
  scope: { accountId: string; sourceContractAddress: string; eventId: string },
  record: SavedStudentPermit,
): SavedStudentPermit {
  storage.setItem(permitStorageKey(scope), JSON.stringify(record));
  return record;
}

export async function checkStudentCompanionHealth(
  companionUrl = DEFAULT_STUDENT_COMPANION_URL,
  fetchFn: typeof fetch = fetch,
): Promise<StudentCompanionHealthResponse | null> {
  const base = assertLoopbackCompanionUrl(companionUrl);
  try {
    const res = await fetchFn(`${base}/health`, {
      method: "GET",
      signal: AbortSignal.timeout(2_500),
      ...localRequest,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<StudentCompanionHealthResponse> | null;
    if (data?.status !== "ok" || data?.service !== "portkey-student-companion" || data?.version !== 1) {
      return null;
    }
    return data as StudentCompanionHealthResponse;
  } catch {
    return null;
  }
}

async function companionPost<T>(
  baseUrl: string,
  pairing: StudentCompanionPairing,
  approval: DeviceApproval,
  path: "/v1/permits/locate" | "/v1/permits/claim",
  payload: unknown,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<T> {
  const url = assertLoopbackCompanionUrl(baseUrl);
  approval.signal.throwIfAborted();
  if (pairing.expiresAt <= Date.now()) {
    throw new StudentCompanionPairingRequiredError("unauthorized", url, "Device approval expired. Try again to reconnect.");
  }
  let res: Response;
  try {
    res = await fetchFn(`${url}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Portkey-Companion-Token": pairing.token,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
      ...localRequest,
    });
  } catch {
    throw new StudentCompanionPairingRequiredError(
      "offline",
      url,
      "Portkey Student stopped responding. Reconnect on this computer to check your previous request.",
    );
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (!res.ok) {
    const err = (body as StudentCompanionErrorResponse | null)?.error;
    const code = err?.code ?? "MIDNIGHT_UNAVAILABLE";
    const message = err?.message ?? `Local student companion returned HTTP ${res.status}.`;
    if (res.status === 401 || code === "UNAUTHORIZED_COMPANION") {
      clearCompanionPairing(approval.sessionStorage);
      throw new StudentCompanionPairingRequiredError("unauthorized", url, "Device approval expired. Try again to reconnect.");
    }
    throw new StudentCompanionActionError(res.status, code, message);
  }

  return body as T;
}

export type ResolveStudentPermitInput = {
  accountId: string;
  identity: StoredStudentIdentityV1;
  source: MidnightSource;
  registry: EventRegistryData;
  eventId: string;
  tierId: string;
  buyerPaymentKeyHash: string;
  storage: CompanionStorage;
  approval: DeviceApproval;
  probeRelayPermitFinalized: (permitId: string) => Promise<boolean>;
  fetchFn?: typeof fetch;
  companionUrlOverride?: string;
  onPhase?: (phase: "generating_proof" | "confirming_permit") => void;
};

export async function resolveStudentPurchasePermit(
  input: ResolveStudentPermitInput,
): Promise<{ permitId: string; recovered: boolean }> {
  const {
    accountId,
    identity,
    source,
    registry,
    eventId,
    tierId,
    buyerPaymentKeyHash,
    storage,
    probeRelayPermitFinalized,
    fetchFn = fetch,
    companionUrlOverride,
    onPhase,
  } = input;

  const secretBytes = lowerHexToBytes(identity.secretHex, 32, "Student credential secret");
  let expectedPermitId: string;
  try {
    expectedPermitId = locatePurchasePermitHex(
      source.sourceContractAddress,
      { eventId, tierId, buyerPaymentKeyHash },
      secretBytes,
    );
  } finally {
    secretBytes.fill(0);
  }

  if (registry.consumedPermits.includes(expectedPermitId)) {
    throw new Error("This student ticket permit was already used to mint a ticket on Cardano.");
  }

  const permitScope = {
    accountId,
    sourceContractAddress: source.sourceContractAddress,
    eventId,
  };
  const saved = readSavedStudentPermit(storage, permitScope);
  if (saved && saved.permitId !== expectedPermitId) {
    if (registry.consumedPermits.includes(saved.permitId)) {
      throw new Error("You have already purchased a student ticket for this event.");
    }
    if (saved.state === "finalized" || (await probeRelayPermitFinalized(saved.permitId).catch(() => false))) {
      throw new Error(
        `Your student permit for this event is already bound to wallet ${saved.buyerPkh.slice(0, 8)}… and tier ${saved.tierId.slice(0, 8)}…. Switch back to that wallet and tier to complete checkout.`,
      );
    }
  }

  // Fast recovery path if a permit for this exact wallet and tier is already finalized on Midnight.
  if (saved && saved.permitId === expectedPermitId) {
    const relaySeesPermit = await probeRelayPermitFinalized(expectedPermitId).catch(() => false);
    if (relaySeesPermit) {
      onPhase?.("confirming_permit");
      saveStudentPermitState(storage, permitScope, {
        ...saved,
        state: "finalized",
        updatedAt: Date.now(),
      });
      return { permitId: expectedPermitId, recovered: true };
    }
  }

  const companionUrl = assertLoopbackCompanionUrl(companionUrlOverride ?? DEFAULT_STUDENT_COMPANION_URL);
  const pairing = await connectStudentCompanion(accountId, companionUrl, input.approval, fetchFn);
  input.approval.signal.throwIfAborted();

  saveStudentPermitState(storage, permitScope, {
    permitId: expectedPermitId,
    tierId,
    buyerPkh: buyerPaymentKeyHash,
    sourceGenesisHash: source.sourceGenesisHash,
    sourceContractAddress: source.sourceContractAddress,
    state: "claiming",
    updatedAt: Date.now(),
  });

  if (saved && saved.permitId === expectedPermitId) {
    const located = await companionPost<StudentPermitLocateResponse>(
      companionUrl,
      pairing,
      input.approval,
      "/v1/permits/locate",
      {
        sourceNetwork: source.sourceNetwork,
        sourceGenesisHash: source.sourceGenesisHash,
        sourceContractAddress: source.sourceContractAddress,
        permitId: expectedPermitId,
      },
      fetchFn,
      20_000,
    );
    if (located.state === "finalized") {
      onPhase?.("confirming_permit");
      saveStudentPermitState(storage, permitScope, {
        permitId: expectedPermitId,
        tierId,
        buyerPkh: buyerPaymentKeyHash,
        sourceGenesisHash: source.sourceGenesisHash,
        sourceContractAddress: source.sourceContractAddress,
        state: "finalized",
        updatedAt: Date.now(),
      });
      return { permitId: expectedPermitId, recovered: true };
    }
  }

  onPhase?.("generating_proof");
  const claimed = await companionPost<StudentPermitClaimResponse>(
    companionUrl,
    pairing,
    input.approval,
    "/v1/permits/claim",
    {
      studentSecretHex: identity.secretHex,
      sourceNetwork: source.sourceNetwork,
      sourceGenesisHash: source.sourceGenesisHash,
      sourceContractAddress: source.sourceContractAddress,
      eventId,
      tierId,
      buyerPaymentKeyHash,
    },
    fetchFn,
    240_000,
  );

  if (claimed.state !== "finalized" || claimed.permitId !== expectedPermitId) {
    throw new Error("Local student companion returned an unexpected permit locator.");
  }

  onPhase?.("confirming_permit");
  saveStudentPermitState(storage, permitScope, {
    permitId: claimed.permitId,
    tierId,
    buyerPkh: buyerPaymentKeyHash,
    sourceGenesisHash: source.sourceGenesisHash,
    sourceContractAddress: source.sourceContractAddress,
    state: "finalized",
    updatedAt: Date.now(),
  });
  return { permitId: claimed.permitId, recovered: claimed.recovered };
}
