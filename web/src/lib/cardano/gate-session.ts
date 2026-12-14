// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { CIP68_USER_PREFIX } from "../../../../packages/sdk/cardano/blueprint.ts";
import { signGateQr } from "../../../../packages/sdk/gate-qr.ts";
import type { CardanoPublicConfig } from "../../../../packages/shared-types/cardano.ts";
import type { CardanoTicketIdentity, GateSessionInfo } from "../../../../packages/shared-types/gate-session.ts";
import type { EventItem, Pass } from "../data.ts";
import { activateGateSessionApi, getGateSessionApi, requestGateSessionChallengeApi } from "../api.ts";
import { extractPkhFromAddressHex, type Cip30RawApi, type ConnectedCardanoWallet } from "./wallet.ts";

const identifier = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const legacyPrefix = "portkey.gate.session.v1:";

// Only a hint for the attendee. The server checks admission again on each request.
export function gateAdmissionNotice(event: Pick<EventItem, "startsAt" | "admissionOpensAt" | "endsAt" | "timeZone">, now: number) {
  const start = Date.parse(event.admissionOpensAt ?? event.startsAt ?? "");
  const end = Date.parse(event.endsAt ?? "");
  if (!(start < end) || (now >= start && now < end)) return null;
  const opening = now < start;
  const boundary = new Date(opening ? start : end);
  let label: string;
  try {
    label = new Intl.DateTimeFormat("en-GB", {
      day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
      timeZone: event.timeZone || "UTC", timeZoneName: "shortOffset",
    }).format(boundary);
  } catch {
    label = boundary.toUTCString();
  }
  return opening
    ? `You can activate your entry QR when admission opens on ${label}.`
    : `Admission ended on ${label}. This ticket can no longer be used for entry.`;
}

type GateWallet = Pick<Cip30RawApi, "getChangeAddress" | "getNetworkId" | "signData">;
type GateSessionBinding = { ticket: CardanoTicketIdentity; eventId: string; tierId: string; temporaryPublicKey: string };

// The browser and the API can have different wall clocks. Use a fresh
// same-origin time sample and monotonic elapsed time for this session only.
export async function gateClock(signal: AbortSignal) {
  const start = performance.now();
  const response = await fetch("/api/v1/health", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]), cache: "no-store", redirect: "error",
  });
  const end = performance.now();
  const server = Number(response.headers.get("X-Portkey-Time"));
  if (!response.ok || !Number.isSafeInteger(server) || server <= 0 || end - start > 2_000) {
    throw new Error("Could not synchronise gate time. Check the API connection and try again.");
  }
  const midpoint = (start + end) / 2;
  return () => Math.floor(server + performance.now() - midpoint);
}

export type ActiveGateSession = {
  now: () => number;
  info: GateSessionInfo;
  privateKey: CryptoKey;
  wallet: GateWallet;
  addressHex: string;
};

export function clearLegacyGateKeys(storage: Pick<Storage, "key" | "length" | "removeItem">) {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith(legacyPrefix)) storage.removeItem(key);
  }
}

export function admissionTicket(pass: Pass, config: CardanoPublicConfig, wallet: ConnectedCardanoWallet) {
  const { policyId, destinationGenesisHash } = config;
  const addressPkh = extractPkhFromAddressHex(wallet.addressHex);
  if (!wallet.isLive || wallet.wrongNetwork || wallet.networkId !== 0 || !addressPkh || addressPkh !== wallet.pkh) {
    throw new Error("Connect the ticket holder’s Cardano Preprod wallet.");
  }
  if (!config.enabled || config.network !== "preprod" || config.networkId !== 0 || !policyId ||
      !/^[0-9a-f]{56}$/.test(policyId) || !identifier.test(destinationGenesisHash) ||
      /^0+$/.test(policyId) || /^0+$/.test(destinationGenesisHash)) {
    throw new Error("The Cardano gate service is unavailable.");
  }
  const chainTicket = pass.chainTicket;
  if (!chainTicket?.extra || chainTicket.version !== 1 || pass.status !== "active" || chainTicket.extra.status !== "active" ||
      !pass.assetId || !/^[0-9a-f]{56}$/.test(pass.assetId) || !uuid.test(pass.eventId) || !uuid.test(pass.tierId) ||
      chainTicket.extra.eventId !== pass.eventId || chainTicket.extra.tierId !== pass.tierId ||
      chainTicket.extra.authorizedHolderPkh !== addressPkh || !pass.refUtxoTxHash || !identifier.test(pass.refUtxoTxHash) ||
      !Number.isSafeInteger(pass.refUtxoIndex) || (pass.refUtxoIndex ?? -1) < 0) {
    throw new Error("Only an active on-chain ticket held by this wallet can open a gate session.");
  }
  return { destinationGenesisHash, policyId, assetNameHex: CIP68_USER_PREFIX + pass.assetId };
}

function verifySession(info: GateSessionInfo, expected: GateSessionBinding, now: number) {
  if (!info || typeof info.gateSessionId !== "string" || !identifier.test(info.gateSessionId) ||
      info.ticket?.destinationGenesisHash !== expected.ticket.destinationGenesisHash ||
      info.ticket?.policyId !== expected.ticket.policyId || info.ticket?.assetNameHex !== expected.ticket.assetNameHex ||
      info.eventId !== expected.eventId || info.tierId !== expected.tierId || info.temporaryPublicKey !== expected.temporaryPublicKey ||
      !Number.isSafeInteger(info.createdAtUnixMs) || !Number.isSafeInteger(info.expiresAtUnixMs) ||
      info.createdAtUnixMs <= 0 || info.createdAtUnixMs >= info.expiresAtUnixMs) {
    throw new Error("The gate session does not match this ticket and temporary key.");
  }
  if (info.state === "expired" || info.expiresAtUnixMs <= now) throw new Error("The gate session expired. Activate a new QR.");
  if (info.state === "revoked") throw new Error("The gate session was revoked. Activate a new QR.");
  if (info.state !== "active") throw new Error("The backend invalidated the gate session.");
  if (info.createdAtUnixMs > now) throw new Error("The gate session is ahead of the API clock. Try activating again in a moment.");
  return info;
}

async function checkWallet(wallet: GateWallet, addressHex: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const [network, address] = await Promise.all([wallet.getNetworkId(), wallet.getChangeAddress()]);
  signal.throwIfAborted();
  if (network !== 0 || address.toLowerCase() !== addressHex) {
    throw new Error("Your wallet account or network changed. Reconnect the ticket holder’s wallet.");
  }
}

export async function activateGateSession(params: {
  pass: Pass; config: CardanoPublicConfig; connected: ConnectedCardanoWallet;
  openWallet: () => Promise<GateWallet>; signal: AbortSignal; now?: () => number;
}): Promise<ActiveGateSession> {
  const { pass, config, connected, openWallet, signal } = params;
  const ticket = admissionTicket(pass, config, connected);
  const challengeNow = params.now ?? await gateClock(signal);
  const addressHex = connected.addressHex.toLowerCase();
  let pair: CryptoKeyPair;
  let temporaryPublicKey: string;
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || globalThis.isSecureContext === false) throw new Error("Web Crypto is unavailable");
    pair = await subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    if (pair.privateKey.extractable) throw new Error("The temporary key is extractable");
    const bytes = await subtle.exportKey("raw", pair.publicKey);
    temporaryPublicKey = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    throw new Error("Use a current browser with Ed25519 Web Crypto over HTTPS or localhost to activate a gate QR.");
  }
  signal.throwIfAborted();
  const wallet = await openWallet();
  await checkWallet(wallet, addressHex, signal);

  const { eventId, tierId } = pass;
  const challenge = await requestGateSessionChallengeApi(eventId, {
    policyId: ticket.policyId, assetNameHex: ticket.assetNameHex, addressHex, temporaryPublicKey,
  }, signal);
  if (challenge?.addressHex !== addressHex || !identifier.test(challenge.challengeId) ||
      typeof challenge.payloadHex !== "string" || !/^(?:[0-9a-f]{2})+$/.test(challenge.payloadHex) ||
      !Number.isSafeInteger(challenge.expiresAtUnixMs) || challenge.expiresAtUnixMs <= challengeNow()) {
    throw new Error("The wallet challenge is invalid or expired. Activate again.");
  }
  await checkWallet(wallet, addressHex, signal);
  const proof = await wallet.signData(challenge.addressHex, challenge.payloadHex);
  if (!proof || ![proof.signature, proof.key].every((value) =>
      typeof value === "string" && /^(?:[0-9a-f]{2})+$/i.test(value) && /[1-9a-f]/i.test(value))) {
    throw new Error("The wallet did not return a CIP-30 signature and public key.");
  }
  await checkWallet(wallet, addressHex, signal);
  if (challenge.expiresAtUnixMs <= challengeNow()) throw new Error("The wallet challenge expired. Activate again.");
  const info = await activateGateSessionApi(eventId, { challengeId: challenge.challengeId, signature: proof.signature, key: proof.key }, signal);
  // Wallet approval and both ownership reads can outlast the initial clock
  // sample. Take a new API timestamp after the session has actually been created.
  const now = params.now ?? await gateClock(signal);
  await checkWallet(wallet, addressHex, signal);
  verifySession(info, { ticket, eventId, tierId, temporaryPublicKey }, now());
  return { info, privateKey: pair.privateKey, wallet, addressHex, now };
}

export async function verifyActiveGateSession(active: ActiveGateSession, signal: AbortSignal, now = active.now) {
  const expected = active.info;
  const [info] = await Promise.all([
    getGateSessionApi(expected.eventId, expected.gateSessionId, signal),
    checkWallet(active.wallet, active.addressHex, signal),
  ]);
  signal.throwIfAborted();
  if (info?.gateSessionId !== expected.gateSessionId || info.createdAtUnixMs !== expected.createdAtUnixMs ||
      info.expiresAtUnixMs !== expected.expiresAtUnixMs) throw new Error("The backend changed the gate session. Activate a new QR.");
  return verifySession(info, expected, now());
}

export async function renderGateQr(active: ActiveGateSession, signal: AbortSignal, now = active.now) {
  signal.throwIfAborted();
  const result = await signGateQr(active.info, active.privateKey, now);
  signal.throwIfAborted();
  return result && result.expiresAtUnixMs > now() ? result : null;
}

// Ed25519 signing is deterministic. Only copy the displayed payload if it
// still matches this session's signed slot after the wallet and server checks.
export async function copyGateQr(active: ActiveGateSession, displayed: string, signal: AbortSignal,
  write: (text: string) => Promise<void>, now = active.now) {
  await verifyActiveGateSession(active, signal, now);
  const current = await renderGateQr(active, signal, now);
  signal.throwIfAborted();
  if (!current || current.qr !== displayed || current.expiresAtUnixMs <= now()) {
    throw new Error("The QR changed. Copy the current code.");
  }
  await write(current.qr);
}
