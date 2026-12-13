import {
  locatePurchasePermitHex,
  lowerHexToBytes,
} from "../../../packages/sdk/student-identity.ts";
import type { EventRegistryData } from "../../../packages/shared-types/cardano.ts";
import {
  DEFAULT_STUDENT_COMPANION_URL,
  type StudentCompanionErrorCode,
  type StudentCompanionErrorResponse,
  type StudentCompanionHealthResponse,
  type StudentPermitClaimResponse,
  type StudentPermitLocateResponse,
} from "../../../packages/shared-types/student-companion.ts";
import type { MidnightSource } from "./api.ts";
import type { StoredStudentIdentityV1 } from "./student-identity.ts";

const PAIRING_STORAGE_KEY = "portkey:student-companion:v1";
const PERMIT_STORAGE_PREFIX = "portkey:student-permit:v1:";
const hex32Pattern = /^[0-9a-f]{64}$/;
const hex28Pattern = /^[0-9a-f]{56}$/;

export type CompanionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type StudentCompanionPairing = {
  url: string;
  token: string;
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

export class StudentCompanionPairingRequiredError extends Error {
  readonly reason: "offline" | "unpaired" | "unauthorized";
  readonly companionUrl: string;

  constructor(
    reason: "offline" | "unpaired" | "unauthorized",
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

export function readCompanionPairing(storage: Pick<Storage, "getItem">): StudentCompanionPairing | null {
  const raw = storage.getItem(PAIRING_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StudentCompanionPairing> | null;
    if (!parsed || typeof parsed.url !== "string" || typeof parsed.token !== "string") return null;
    const url = assertLoopbackCompanionUrl(parsed.url);
    const token = parsed.token.trim();
    if (token.length < 32) return null;
    return { url, token };
  } catch {
    return null;
  }
}

export function saveCompanionPairing(
  storage: Pick<Storage, "setItem">,
  input: { url?: string; token: string },
): StudentCompanionPairing {
  const url = assertLoopbackCompanionUrl(input.url ?? DEFAULT_STUDENT_COMPANION_URL);
  const token = input.token.trim();
  if (token.length < 32) {
    throw new Error("Enter the pairing token shown by your local student companion.");
  }
  const pairing: StudentCompanionPairing = { url, token };
  storage.setItem(PAIRING_STORAGE_KEY, JSON.stringify(pairing));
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
      cache: "no-store",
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
  token: string,
  path: "/v1/permits/locate" | "/v1/permits/claim",
  payload: unknown,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<T> {
  const url = assertLoopbackCompanionUrl(baseUrl);
  let res: Response;
  try {
    res = await fetchFn(`${url}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Portkey-Companion-Token": token,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch {
    throw new StudentCompanionPairingRequiredError(
      "offline",
      url,
      "Local student companion stopped responding while proving your eligibility.",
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
      throw new StudentCompanionPairingRequiredError("unauthorized", url, message);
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

  const pairing = readCompanionPairing(storage);
  const companionUrl = assertLoopbackCompanionUrl(
    companionUrlOverride ?? pairing?.url ?? DEFAULT_STUDENT_COMPANION_URL,
  );
  const health = await checkStudentCompanionHealth(companionUrl, fetchFn);
  if (!health) {
    throw new StudentCompanionPairingRequiredError(
      "offline",
      companionUrl,
      `Start the Portkey local student companion at ${companionUrl} to generate your private Midnight proof automatically.`,
    );
  }
  if (!pairing?.token) {
    throw new StudentCompanionPairingRequiredError(
      "unpaired",
      companionUrl,
      `Enter the pairing token shown by your local student companion (${companionUrl}).`,
    );
  }
  if (!health.configured) {
    throw new Error(
      "Your local student companion does not have a Midnight wallet seed configured yet.",
    );
  }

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
      pairing.token,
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
    pairing.token,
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
