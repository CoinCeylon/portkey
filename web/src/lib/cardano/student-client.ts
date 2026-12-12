// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0
"use client";

import { deriveStudentCommitmentHex } from "@sdk/cardano/datum.ts";
import { bytesToHex, hexToBytes } from "@sdk/cardano/datum.ts";

const SECRET_STORAGE_KEY = "portkey.student.secret.v1";

export function getOrCreateStudentSecret(): Uint8Array {
  if (typeof window === "undefined") {
    return new Uint8Array(32);
  }
  const existing = window.localStorage.getItem(SECRET_STORAGE_KEY);
  if (existing && /^[0-9a-f]{64}$/i.test(existing)) {
    return hexToBytes(existing);
  }
  const fresh = new Uint8Array(32);
  window.crypto.getRandomValues(fresh);
  window.localStorage.setItem(SECRET_STORAGE_KEY, bytesToHex(fresh));
  return fresh;
}

export async function getLocalStudentCommitment(): Promise<string> {
  const secret = getOrCreateStudentSecret();
  return deriveStudentCommitmentHex(secret);
}
