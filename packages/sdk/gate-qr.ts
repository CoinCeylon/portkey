import type { GateQrMessageV1, GateQrPayloadV1, GateSessionInfo } from '../shared-types/gate-session.ts';

export const GATE_QR_DOMAIN = 'portkey:gate-qr';
export const GATE_QR_VERSION = 1;
export const GATE_QR_SLOT_MS = 30_000;
export const GATE_QR_MAX_BYTES = 512;
const maxSlot = Math.floor(Number.MAX_SAFE_INTEGER / GATE_QR_SLOT_MS) - 1;
const hex32 = /^[0-9a-f]{64}$/;
const eventUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function signingFields(message: GateQrMessageV1) {
  const { domain, version, gateSessionId, ticket, eventId, timeSlot, expiresAtUnixMs } = message;
  return [
    domain, version, gateSessionId, ticket.destinationGenesisHash, ticket.policyId, ticket.assetNameHex,
    eventId, timeSlot, expiresAtUnixMs,
  ];
}

export function encodeGateQrSigningBytes(message: GateQrMessageV1) {
  return new TextEncoder().encode(JSON.stringify(signingFields(message)));
}

export function encodeGateQr(payload: GateQrPayloadV1): string {
  return JSON.stringify([...signingFields(payload), payload.signature]);
}

export function decodeGateQr(text: unknown): GateQrPayloadV1 | null {
  if (typeof text !== 'string' || text.length > GATE_QR_MAX_BYTES || /[^\x20-\x7e]/.test(text)) return null;
  let fields: unknown;
  try {
    fields = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(fields) || fields.length !== 10) return null;
  const [domain, version, gateSessionId, destinationGenesisHash, policyId, assetNameHex, eventId, timeSlot,
    expiresAtUnixMs, signature] = fields as unknown[];
  if (domain !== GATE_QR_DOMAIN || version !== GATE_QR_VERSION ||
      typeof gateSessionId !== 'string' || !hex32.test(gateSessionId) ||
      typeof destinationGenesisHash !== 'string' || !hex32.test(destinationGenesisHash) ||
      typeof policyId !== 'string' || !/^[0-9a-f]{56}$/.test(policyId) ||
      typeof assetNameHex !== 'string' || !/^(?:[0-9a-f]{2}){0,32}$/.test(assetNameHex) ||
      typeof eventId !== 'string' || !eventUuid.test(eventId) ||
      typeof timeSlot !== 'number' || !Number.isSafeInteger(timeSlot) || timeSlot < 0 || timeSlot > maxSlot ||
      typeof expiresAtUnixMs !== 'number' || !Number.isSafeInteger(expiresAtUnixMs) || expiresAtUnixMs <= 0 ||
      typeof signature !== 'string' || !/^[0-9a-f]{128}$/.test(signature)) return null;

  const payload: GateQrPayloadV1 = { domain, version, gateSessionId, ticket: { destinationGenesisHash, policyId, assetNameHex },
    eventId, timeSlot, expiresAtUnixMs, signature };
  return encodeGateQr(payload) === text ? payload : null;
}

/** Sign locally with the private CryptoKey paired with the session's temporary public key. */
export async function signGateQr(session: GateSessionInfo, privateKey: CryptoKey, now = Date.now) {
  const time = now();
  const timeSlot = Math.floor(time / GATE_QR_SLOT_MS);
  if (session.state !== 'active' || !Number.isSafeInteger(time) || time < 0 || timeSlot > maxSlot ||
      !Number.isSafeInteger(session.createdAtUnixMs) || !Number.isSafeInteger(session.expiresAtUnixMs) ||
      time < session.createdAtUnixMs || time >= session.expiresAtUnixMs) return null;
  const expiresAtUnixMs = Math.min((timeSlot + 1) * GATE_QR_SLOT_MS, session.expiresAtUnixMs);
  const message: GateQrMessageV1 = {
    domain: GATE_QR_DOMAIN, version: GATE_QR_VERSION, gateSessionId: session.gateSessionId, ticket: { ...session.ticket },
    eventId: session.eventId, timeSlot, expiresAtUnixMs,
  };
  const bytes = await globalThis.crypto.subtle.sign('Ed25519', privateKey, encodeGateQrSigningBytes(message));
  const completed = now();
  if (!Number.isSafeInteger(completed) || completed < time || completed >= expiresAtUnixMs) return null;
  const signature = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { qr: encodeGateQr({ ...message, signature }), expiresAtUnixMs };
}
