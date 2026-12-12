import { ed25519 } from "@noble/curves/ed25519.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import { encodePurchaseAuthorization } from "../../../../packages/sdk/purchase-permit.ts";
import type { CardanoDataSignature, CardanoWalletChallenge } from "../../../../packages/shared-types/wallet-signature.ts";
import type { PurchasePermitV1 } from "../../../../packages/shared-types/purchase-permit.ts";
import {
  ApiClientError,
  authorizePurchaseApi,
  recoverPurchaseApi,
  requestPurchaseChallengeApi,
  type AuthorizedPurchase,
  type PurchaseApiResult,
} from "../api.ts";

export type ExpectedPurchase = Omit<PurchasePermitV1, "protocolVersion"> & {
  destinationGenesisHash: string;
  destinationPolicyId: string;
  verificationKey: string;
};

export function verifyPurchaseAuthorization(signed: AuthorizedPurchase, expected: ExpectedPurchase, now = Date.now()) {
  const { verificationKey, ...binding } = expected;
  const authorization = signed?.authorization;
  if (signed?.state !== "authorized" || !authorization ||
      Object.entries(binding).some(([key, value]) => authorization[key as keyof typeof binding] !== value) ||
      signed.verificationKey !== verificationKey || !/^[0-9a-f]{64}$/.test(verificationKey) ||
      typeof signed.signature !== "string" || !/^[0-9a-f]{128}$/.test(signed.signature) ||
      !Number.isSafeInteger(signed.finalizedBlock?.height) || signed.finalizedBlock.height < 0 ||
      typeof signed.finalizedBlock?.hash !== "string" || !/^[0-9a-f]{64}$/.test(signed.finalizedBlock.hash) ||
      typeof authorization.expiresAtUnixMs !== "string" || !/^[1-9][0-9]{0,19}$/.test(authorization.expiresAtUnixMs)) {
    throw new Error("Purchase authorization does not match this wallet, ticket or configured chain route.");
  }
  const expiresAtUnixMs = BigInt(authorization.expiresAtUnixMs);
  if (expiresAtUnixMs <= BigInt(now)) throw new Error("The purchase authorization expired.");
  const message = encodePurchaseAuthorization({ ...authorization, expiresAtUnixMs });
  if (!ed25519.verify(hexToBytes(signed.signature), message, hexToBytes(verificationKey), { zip215: false })) {
    throw new Error("Purchase authorization signature does not match the configured relay key.");
  }
  return signed;
}

type PollOptions = {
  timeoutMs?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
};

/** Caps both the HTTP calls and the total waiting time for each purchase stage. */
export async function pollPurchase<T>(
  request: (signal: AbortSignal) => Promise<PurchaseApiResult<T>>,
  { timeoutMs = 60_000, now = Date.now, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: PollOptions = {},
): Promise<T> {
  const deadline = now() + timeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  let backoff = 1_000;
  let pendingCode = "PURCHASE_PENDING";
  while (!signal.aborted && now() < deadline) {
    let retryAfterMs: number | undefined;
    try {
      const result = await request(signal);
      if (signal.aborted || now() >= deadline) break;
      if (result.state === "ready") return result.data;
      pendingCode = result.code;
      retryAfterMs = result.retryAfterMs;
    } catch (error) {
      if (signal.aborted) break;
      if (!(error instanceof ApiClientError) || error.status !== 429 || error.retryAfterSeconds === undefined) throw error;
      pendingCode = error.code;
      retryAfterMs = error.retryAfterSeconds * 1000;
    }
    const delay = Math.max(backoff, retryAfterMs ?? 0);
    if (now() + delay >= deadline) break;
    await wait(delay);
    backoff = Math.min(backoff * 2, 8_000);
  }
  throw new ApiClientError(202, pendingCode, "Purchase authorization is still pending. Retry with the same permit ID.");
}

function checkChallenge(challenge: CardanoWalletChallenge, addressHex: string) {
  if (challenge?.addressHex !== addressHex ||
      typeof challenge.challengeId !== "string" || !/^[0-9a-f]{64}$/.test(challenge.challengeId) ||
      typeof challenge.payloadHex !== "string" || !/^(?:[0-9a-f]{2})+$/.test(challenge.payloadHex) ||
      !Number.isSafeInteger(challenge.expiresAtUnixMs) || challenge.expiresAtUnixMs <= Date.now()) {
    throw new Error("Invalid or expired wallet challenge for this Cardano address.");
  }
}

export async function obtainPurchaseAuthorization(
  expected: ExpectedPurchase,
  addressHex: string,
  signData: (address: string, payload: string) => Promise<CardanoDataSignature>,
) {
  const { eventId, tierId, permitId } = expected;
  const challenge = await pollPurchase((signal) => requestPurchaseChallengeApi(eventId, tierId, permitId, addressHex, signal));
  checkChallenge(challenge, addressHex);
  const proof = await signData(challenge.addressHex, challenge.payloadHex);
  const input = { permitId, challengeId: challenge.challengeId, signature: proof.signature, key: proof.key };
  let signed: AuthorizedPurchase;
  try {
    signed = await pollPurchase((signal) => authorizePurchaseApi(eventId, tierId, input, signal));
  } catch (error) {
    // A replay or lost response may mean the original authorization was already committed.
    if (error instanceof ApiClientError && error.code !== "WALLET_CHALLENGE_REPLAYED" && error.status < 500) throw error;
    signed = await pollPurchase((signal) => recoverPurchaseApi(eventId, tierId, permitId, signal));
  }
  return verifyPurchaseAuthorization(signed, expected);
}
