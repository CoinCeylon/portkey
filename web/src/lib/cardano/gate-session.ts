// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0
"use client";

import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, hexToBytes } from "@sdk/cardano/datum.ts";
import type { GateDelegationV1, GateQrEnvelopeV1 } from "@shared/cardano.ts";
import { signCip8Data, type ConnectedCardanoWallet } from "./wallet";

const UTF8 = new TextEncoder();
const SESSION_PREFIX = "portkey.gate.session.v1:";
const DELEGATION_TTL_MS = 15 * 60 * 1000;

export interface ActiveGateSession {
  gatePrivKeyHex: string;
  delegation: GateDelegationV1;
  isLiveCip8: boolean;
}

function delegationStorageKey(assetId: string): string {
  return `${SESSION_PREFIX}${assetId.toLowerCase()}`;
}

export function encodeGateDelegationPayload(
  delegation: Pick<GateDelegationV1, "domain" | "assetId" | "eventId" | "gatePubKey" | "validUntil" | "walletAddressHex">,
): Uint8Array {
  return UTF8.encode(
    JSON.stringify({
      domain: delegation.domain,
      assetId: delegation.assetId.toLowerCase(),
      eventId: delegation.eventId.toLowerCase(),
      gatePubKey: delegation.gatePubKey.toLowerCase(),
      validUntil: delegation.validUntil,
      walletAddressHex: delegation.walletAddressHex.toLowerCase(),
    }),
  );
}

export function loadCachedGateSession(assetId: string): ActiveGateSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(delegationStorageKey(assetId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveGateSession;
    if (!parsed?.delegation?.validUntil || Date.now() > parsed.delegation.validUntil - 5_000) {
      window.sessionStorage.removeItem(delegationStorageKey(assetId));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function activateGateSession(params: {
  assetId: string;
  eventId: string;
  wallet: ConnectedCardanoWallet | null;
}): Promise<ActiveGateSession> {
  const assetId = params.assetId.toLowerCase();
  const cached = loadCachedGateSession(assetId);
  if (cached && (!params.wallet?.isLive || cached.isLiveCip8)) {
    return cached;
  }

  const privKey = ed25519.utils.randomSecretKey();
  const pubKey = ed25519.getPublicKey(privKey);
  const validUntil = Date.now() + DELEGATION_TTL_MS;
  const walletAddressHex = (params.wallet?.addressHex || `60${"11".repeat(28)}`).toLowerCase();

  const delegationCore = {
    domain: "portkey:gate-session:v1" as const,
    assetId,
    eventId: params.eventId.toLowerCase(),
    gatePubKey: bytesToHex(pubKey),
    validUntil,
    walletAddressHex,
  };

  let signature = "00".repeat(64);
  let key = "00".repeat(32);
  let isLiveCip8 = false;

  if (params.wallet?.isLive) {
    if (params.wallet.wrongNetwork) {
      throw new Error("Switch wallet to Cardano Preprod before activating gate QR");
    }
    const payload = encodeGateDelegationPayload(delegationCore);
    const sigRes = await signCip8Data(params.wallet.id, walletAddressHex, payload);
    signature = sigRes.signature;
    key = sigRes.key;
    isLiveCip8 = true;
  }

  const session: ActiveGateSession = {
    gatePrivKeyHex: bytesToHex(privKey),
    delegation: {
      ...delegationCore,
      signature,
      key,
    },
    isLiveCip8,
  };

  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(delegationStorageKey(assetId), JSON.stringify(session));
    } catch {
      /* sessionStorage quota ignore */
    }
  }
  return session;
}

export function buildRotatingQrPayload(session: ActiveGateSession, tierId?: string): string {
  const ts = Date.now();
  const msg = UTF8.encode(`${session.delegation.assetId}|${ts}`);
  const sig = ed25519.sign(msg, hexToBytes(session.gatePrivKeyHex));
  const envelope: GateQrEnvelopeV1 & { tierId?: string } = {
    v: 1,
    assetId: session.delegation.assetId,
    eventId: session.delegation.eventId,
    ts,
    sig: bytesToHex(sig),
    delegation: session.delegation,
    ...(tierId ? { tierId } : {}),
  };
  return JSON.stringify(envelope);
}
