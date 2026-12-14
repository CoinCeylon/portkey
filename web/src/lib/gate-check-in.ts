import { decodeGateQr, GATE_QR_MAX_BYTES } from "../../../packages/sdk/gate-qr.ts";
import { CARDANO_PREPROD_CONFIRMATION_DEPTH } from "../../../packages/shared-types/cardano.ts";
import type { GateCheckInInfo, GateRedemptionState } from "../../../packages/shared-types/gate-checkin.ts";
import { ApiClientError, getGateCheckInApi, reserveGateCheckInApi } from "./api.ts";

export type ScannerScope = { accountId: string; eventId: string; gate: string | null };
export type Recovery = { ids: string[]; uncertain: boolean };
const checkInId = /^[0-9a-f]{64}$/;
const scopeKey = (scope: ScannerScope) => `portkey.gate.check-ins.v1:${JSON.stringify([scope.accountId, scope.eventId, scope.gate])}`;
const maxSaved = 12;

// A pasted code is a snapshot. Its countdown is only a hint. The API checks
// the signature, time and current ownership again before reserving a ticket.
export function pastedQrExpiry(text: string, eventId: string) {
  const qr = decodeGateQr(text);
  return qr?.eventId === eventId ? qr.expiresAtUnixMs : null;
}

export function pastedQrSeconds(expiresAt: number, now: number) {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

export function loadCheckInRecovery(storage: Pick<Storage, "getItem"> | undefined, scope: ScannerScope): Recovery {
  try {
    const value = JSON.parse(storage?.getItem(scopeKey(scope)) ?? "null") as Partial<Recovery> | null;
    const ids = Array.isArray(value?.ids) ? value.ids.filter((id) => typeof id === "string" && checkInId.test(id)) : [];
    return { ids: [...new Set(ids)].slice(0, maxSaved), uncertain: value?.uncertain === true };
  } catch {
    return { ids: [], uncertain: false };
  }
}

export function saveCheckInRecovery(storage: Pick<Storage, "setItem"> | undefined, scope: ScannerScope, recovery: Recovery) {
  try {
    storage?.setItem(scopeKey(scope), JSON.stringify(recovery));
    return !!storage;
  } catch {
    return false;
  }
}

export function rememberCheckIn(recovery: Recovery, id?: string): Recovery {
  return { uncertain: false, ids: id ? [id, ...recovery.ids.filter((saved) => saved !== id)].slice(0, maxSaved) : recovery.ids };
}

const labels: Record<GateRedemptionState, string> = {
  pending_redemption: "Awaiting blockchain redemption",
  redemption_prepared: "Redemption transaction prepared",
  redemption_submitting: "Submitting redemption transaction",
  redemption_submitted: "Awaiting blockchain confirmation",
  redemption_uncertain: "Redemption outcome uncertain",
  redemption_confirmed: "Cardano redemption confirmed",
  redemption_failed: "Redemption failed",
  redemption_conflict: "Ticket already redeemed",
};

export function checkInLabel(status: GateCheckInInfo) {
  if (status.failure === "owner_changed") return "Ticket ownership changed";
  if (status.failure === "ticket_ineligible") return "Ticket ineligible for redemption";
  if (status.failure === "provider_unavailable" && status.state === "pending_redemption") return "Ownership service unavailable";
  return labels[status.state];
}

export function isTerminalCheckIn(state: GateRedemptionState) {
  return state === "redemption_confirmed" || state === "redemption_failed" || state === "redemption_conflict";
}

function verifyCheckIn(record: GateCheckInInfo, scope: ScannerScope, expectedId?: string) {
  if (!record || !Object.hasOwn(labels, record.state) || typeof record.checkInId !== "string" || !checkInId.test(record.checkInId) ||
      (expectedId && expectedId !== record.checkInId) || record.eventId !== scope.eventId ||
      (scope.gate !== null && record.gate !== scope.gate) ||
      !Number.isSafeInteger(record.createdAtUnixMs) ||
      (record.transactionId !== undefined && (typeof record.transactionId !== "string" || !checkInId.test(record.transactionId)))) {
    throw new ApiClientError(502, "INVALID_CHECK_IN_RESPONSE", "The backend returned a check-in outside this event or gate.");
  }
  const confirmation = record.confirmation;
  if (record.state === "redemption_confirmed" &&
      (!confirmation || confirmation.transactionId !== record.transactionId || typeof confirmation.transactionId !== "string" ||
        !Number.isSafeInteger(confirmation.blockHeight) || confirmation.blockHeight < 0 ||
        typeof confirmation.blockHash !== "string" || !checkInId.test(confirmation.blockHash) ||
        !Number.isSafeInteger(confirmation.confirmations) || confirmation.confirmations < CARDANO_PREPROD_CONFIRMATION_DEPTH)) {
    throw new ApiClientError(502, "INVALID_CHECK_IN_RESPONSE", "The backend returned incomplete redemption confirmation.");
  }
  return record;
}

export async function reserveCheckIn(scope: ScannerScope, exactText: string, signal?: AbortSignal) {
  if (!exactText || exactText.length > GATE_QR_MAX_BYTES) {
    throw new ApiClientError(400, "GATE_QR_INVALID", "Scan or paste a valid Portkey QR.");
  }
  const result = await reserveGateCheckInApi(scope.eventId, exactText, scope.gate, signal);
  if (result.reservation) verifyCheckIn(result.reservation, scope);
  return result;
}

/** Camera detections and manual submission share the same in-flight reservation guard. */
export function createReservationRequest() {
  let active: AbortController | undefined;
  return {
    async run(task: (signal: AbortSignal) => Promise<void>) {
      if (active) return;
      active = new AbortController();
      try { await task(active.signal); }
      finally { active = undefined; }
    },
    cancel() { active?.abort(); },
  };
}

export function checkInError(error: unknown) {
  if (error instanceof ApiClientError) {
    switch (error.code) {
      case "GATE_QR_EXPIRED": return "QR expired. Ask the attendee to show a fresh code.";
      case "GATE_QR_NOT_YET_VALID": return "QR is not valid yet. Ask the attendee to check their device clock.";
      case "GATE_SESSION_INACTIVE": return "Gate session is inactive. Ask the attendee to activate a fresh QR.";
      case "GATE_TICKET_OWNER_CHANGED": return "Ticket ownership changed. Ask for the current holder’s gate QR.";
      case "GATE_TICKET_INELIGIBLE": return "Ticket is ineligible. It may be listed, redeemed, or held by a different wallet.";
      case "SCANNER_FORBIDDEN":
      case "SCANNER_GATE_REQUIRED": return "This account lacks access to the selected event or gate.";
      case "UNAUTHENTICATED": return "Scanner sign-in expired. Sign in again to recover this check-in.";
      case "GATE_CHECK_IN_NOT_FOUND": return "This reservation is unavailable for your current event and gate.";
      case "GATE_QR_SCOPE_MISMATCH":
      case "GATE_TICKET_SCOPE_MISMATCH": return "This QR belongs to a different event or ticket route.";
      case "GATE_QR_INVALID":
      case "GATE_QR_LIFETIME_INVALID":
      case "GATE_QR_SIGNATURE_INVALID":
      case "GATE_TICKET_NOT_FOUND": return "Invalid ticket or QR. Ask for the attendee’s current Portkey code.";
      case "GATE_OWNERSHIP_UNAVAILABLE":
      case "GATE_OWNERSHIP_STALE":
      case "GATE_OWNERSHIP_INVALID": return "The Cardano ownership service is unavailable. Try again when it recovers.";
      default:
        if (error.status === 429) return "Too many requests. Wait before trying again.";
        if (error.status === 403) return "This request is outside your current scanner permissions.";
        if (error.status === 503) return "The check-in service is unavailable.";
        return error.message;
    }
  }
  return "The check-in service is unavailable.";
}

export function isAmbiguousReservation(error: unknown) {
  return !(error instanceof ApiClientError) ||
    (error.status >= 500 && !["GATE_OWNERSHIP_UNAVAILABLE", "GATE_OWNERSHIP_STALE", "GATE_OWNERSHIP_INVALID"].includes(error.code));
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });
}

type PollOptions = {
  signal: AbortSignal; onUpdate: (status: GateCheckInInfo) => void; onUnavailable: (message: string) => void;
  timeoutMs?: number; now?: () => number; pause?: typeof wait;
};

export async function pollCheckIn(scope: ScannerScope, id: string, {
  signal, onUpdate, onUnavailable, timeoutMs = 75_000, now = Date.now, pause = wait,
}: PollOptions) {
  if (!checkInId.test(id)) throw new Error("Invalid check-in ID.");
  const deadline = now() + timeoutMs;
  const polling = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  let delay = 1_000;
  while (!polling.aborted && now() < deadline) {
    let retryAfterMs = 0;
    try {
      const response = await getGateCheckInApi(scope.eventId, id, AbortSignal.any([polling, AbortSignal.timeout(6_000)]));
      if (polling.aborted || now() >= deadline) break;
      const status = verifyCheckIn(response, scope, id);
      onUpdate(status);
      if (isTerminalCheckIn(status.state)) return;
    } catch (error) {
      if (polling.aborted) break;
      const retryable = error instanceof ApiClientError
        ? error.status === 429 || (error.status >= 500 && error.code !== "INVALID_CHECK_IN_RESPONSE")
        : error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
      if (!retryable) throw error;
      onUnavailable(checkInError(error));
      if (error instanceof ApiClientError) retryAfterMs = (error.retryAfterSeconds ?? 0) * 1_000;
    }
    const interval = Math.max(delay, retryAfterMs);
    if (now() + interval >= deadline) break;
    await pause(interval, polling);
    delay = Math.min(delay * 2, 8_000);
  }
  if (!signal.aborted) onUnavailable("Automatic status checks paused. Use Check status to continue.");
}
