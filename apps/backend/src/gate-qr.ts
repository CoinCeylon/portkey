import { ed25519 } from '@noble/curves/ed25519.js';
import type { Router } from 'express';
import { z } from 'zod';
import { decodeGateQr, encodeGateQrSigningBytes, GATE_QR_MAX_BYTES, GATE_QR_SLOT_MS } from '../../../packages/sdk/gate-qr.ts';
import type { GateQrPayloadV1, GateQrValidationResult, GateSessionInfo } from '../../../packages/shared-types/gate-session.ts';
import type { createAuth } from './auth.ts';
import { gateSchema, uuid } from './events.ts';
import { parseGateTemporaryPublicKey, type createGateSessions } from './gate-sessions.ts';
import { ApiError, jsonRequired, parse } from './http.ts';
import type { createStaff } from './staff.ts';
import { requireFreshOwnership, requireOwnershipAtLeast } from './ticket-ownership.ts';

export const gateQrScanInput = z.strictObject({ qr: z.string().min(1).max(GATE_QR_MAX_BYTES), gate: gateSchema.optional() });

function requireQrTime(qr: GateQrPayloadV1, now: number) {
  const startsAt = qr.timeSlot * GATE_QR_SLOT_MS;
  if (qr.expiresAtUnixMs <= startsAt || qr.expiresAtUnixMs > startsAt + GATE_QR_SLOT_MS) {
    throw new ApiError(400, 'GATE_QR_LIFETIME_INVALID', 'QR expiry must be within its time slot');
  }
  if (now < startsAt) throw new ApiError(409, 'GATE_QR_NOT_YET_VALID', 'QR time slot has not started');
  if (now >= qr.expiresAtUnixMs) throw new ApiError(410, 'GATE_QR_EXPIRED', 'QR code has expired');
}

function requireBindings(qr: GateQrPayloadV1, session: GateSessionInfo, time: number) {
  if (time < session.createdAtUnixMs) throw new ApiError(409, 'GATE_SESSION_INACTIVE', 'Gate session is inactive');
  if (qr.gateSessionId !== session.gateSessionId || qr.eventId !== session.eventId ||
      qr.ticket.destinationGenesisHash !== session.ticket.destinationGenesisHash ||
      qr.ticket.policyId !== session.ticket.policyId || qr.ticket.assetNameHex !== session.ticket.assetNameHex) {
    throw new ApiError(409, 'GATE_QR_SCOPE_MISMATCH', 'QR code does not match the ticket gate session');
  }
  if (qr.expiresAtUnixMs > session.expiresAtUnixMs) {
    throw new ApiError(400, 'GATE_QR_LIFETIME_INVALID', 'QR expiry exceeds the gate session expiry');
  }
}

export function createGateQrValidator(sessions: ReturnType<typeof createGateSessions>, staff: ReturnType<typeof createStaff>,
  now: () => number) {
  return {
    /** Use this inside the trusted scanner operation. The callback must re-read the authenticated login on every call. */
    async validate(eventId: string, gate: string | undefined, qrText: string, requireScannerId: () => string) {
      const scannerId = requireScannerId();
      function requireAccess() {
        const assignment = staff.scannerEvent(scannerId, eventId, gate);
        if (assignment.gate && gate === undefined) throw new ApiError(403, 'SCANNER_GATE_REQUIRED', 'Select the assigned gate');
      }
      requireAccess();

      const qr = decodeGateQr(qrText);
      if (!qr) throw new ApiError(400, 'GATE_QR_INVALID', 'QR code is malformed or unsupported');
      if (qr.eventId !== eventId) throw new ApiError(409, 'GATE_QR_SCOPE_MISMATCH', 'QR code does not match the selected event');
      const time = now();
      requireQrTime(qr, time);
      const { session, readOwnership } = sessions.prepareVerification(eventId, qr.gateSessionId);
      requireBindings(qr, session, time);
      const publicKey = parseGateTemporaryPublicKey(session.temporaryPublicKey);
      if (!publicKey || !ed25519.verify(Buffer.from(qr.signature, 'hex'), encodeGateQrSigningBytes(qr), publicKey, { zip215: false })) {
        throw new ApiError(403, 'GATE_QR_SIGNATURE_INVALID', 'QR signature did not verify');
      }

      const reading = await readOwnership();
      requireOwnershipAtLeast(reading.observation, session.observation);
      if (reading.eventId !== eventId || reading.tierId !== session.tierId) {
        throw new ApiError(409, 'GATE_TICKET_SCOPE_MISMATCH', 'Cardano ticket does not match the event or tier');
      }
      if (reading.ownerPaymentKeyHash !== session.ownerPaymentKeyHash) {
        throw new ApiError(409, 'GATE_TICKET_OWNER_CHANGED', 'Cardano ticket ownership changed after gate session activation');
      }

      // The check-in operation runs this again inside its write transaction.
      const recheckLocal = () => {
        if (requireScannerId() !== scannerId) throw new ApiError(403, 'SCANNER_FORBIDDEN', 'Scanning access is unavailable');
        requireAccess();
        const current = sessions.getActive(eventId, qr.gateSessionId);
        if (!current || current.ownerPaymentKeyHash !== session.ownerPaymentKeyHash ||
            current.temporaryPublicKey !== session.temporaryPublicKey || current.tierId !== session.tierId) {
          throw new ApiError(409, 'GATE_SESSION_INACTIVE', 'Gate session is inactive');
        }
        const time = now();
        requireQrTime(qr, time);
        requireBindings(qr, current, time);
        requireFreshOwnership(reading.observation, time);
        return time;
      };
      recheckLocal();
      return {
        ticket: { ...session.ticket }, eventId, tierId: session.tierId, gateSessionId: session.gateSessionId,
        scannerId, ownerPaymentKeyHash: session.ownerPaymentKeyHash, observation: { ...reading.observation }, recheckLocal,
      };
    },
  };
}

export function mountGateQr(api: Router, auth: ReturnType<typeof createAuth>, validator: ReturnType<typeof createGateQrValidator>) {
  api.post('/events/:eventId/gate-qr/validate', jsonRequired, async (req, res) => {
    const identity = auth.requireIdentity(req, true);
    auth.limitRequests('gate-qr-validate', identity, req.socket.remoteAddress ?? 'unknown', 60, 300, 'GATE_QR_RATE_LIMITED');
    const eventId = parse(uuid, req.params.eventId);
    const { gate, qr } = parse(gateQrScanInput, req.body);
    await validator.validate(eventId, gate, qr, () => auth.requireIdentity(req, true).id);
    res.json({ state: 'verified_not_admitted' } satisfies GateQrValidationResult);
  });
}
