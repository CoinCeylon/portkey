import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Router } from 'express';
import { z } from 'zod';
import type { GateCheckInConflict, GateCheckInInfo } from '../../../packages/shared-types/gate-checkin.ts';
import type { createAuth } from './auth.ts';
import { transaction } from './db.ts';
import { uuid } from './events.ts';
import { gateQrScanInput, type createGateQrValidator } from './gate-qr.ts';
import { ApiError, jsonRequired, parse } from './http.ts';
import type { createStaff } from './staff.ts';

const identifier = z.string().regex(/^[0-9a-f]{64}$/);

export function createGateCheckIns(db: DatabaseSync, staff: ReturnType<typeof createStaff>,
  validator: ReturnType<typeof createGateQrValidator>) {
  const publicFields = 'id AS checkInId, event_id AS eventId, tier_id AS tierId, gate, created_at AS createdAtUnixMs, state';
  const insert = db.prepare(`
    INSERT INTO gate_checkins (id, destination_genesis_hash, policy_id, asset_name_hex, event_id, tier_id,
      gate, scanner_user_id, gate_session_id, owner_payment_key_hash,
      ownership_block_height, ownership_block_hash, ownership_observed_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (destination_genesis_hash, policy_id, asset_name_hex) DO NOTHING
    RETURNING ${publicFields}
  `);
  const byTicket = db.prepare(`
    SELECT ${publicFields} FROM gate_checkins
    WHERE destination_genesis_hash = ? AND policy_id = ? AND asset_name_hex = ?
  `);
  const byId = db.prepare(`SELECT ${publicFields} FROM gate_checkins WHERE event_id = ? AND id = ?`);

  return {
    async reserve(eventId: string, gate: string | undefined, qr: string, requireScannerId: () => string):
      Promise<GateCheckInInfo | GateCheckInConflict> {
      const { ticket, tierId, scannerId, gateSessionId, ownerPaymentKeyHash, observation, recheckLocal } =
        await validator.validate(eventId, gate, qr, requireScannerId);

      return transaction(db, () => {
        const createdAt = recheckLocal();
        const { destinationGenesisHash, policyId, assetNameHex } = ticket;
        const id = randomBytes(32).toString('hex');
        const inserted = insert.get(id, destinationGenesisHash, policyId, assetNameHex, eventId, tierId, gate ?? null,
          scannerId, gateSessionId, ownerPaymentKeyHash, observation.blockHeight, observation.blockHash,
          observation.observedAtUnixMs, createdAt) as GateCheckInInfo | undefined;
        if (inserted) return inserted;

        const existing = byTicket.get(destinationGenesisHash, policyId, assetNameHex) as GateCheckInInfo | undefined;
        if (!existing) throw new Error('Unable to persist gate check-in');
        const assignment = staff.scannerEvent(scannerId, eventId);
        if (existing.eventId !== eventId || (assignment.gate !== null && assignment.gate !== existing.gate)) {
          return { state: 'reservation_exists' };
        }
        return { state: 'reservation_exists', reservation: existing };
      });
    },

    status(eventId: string, checkInId: string, scannerId: string): GateCheckInInfo {
      const assignment = staff.scannerEvent(scannerId, eventId);
      const existing = byId.get(eventId, checkInId) as GateCheckInInfo | undefined;
      if (!existing || (assignment.gate !== null && assignment.gate !== existing.gate)) {
        throw new ApiError(404, 'GATE_CHECK_IN_NOT_FOUND', 'Check-in reservation is unavailable');
      }
      return existing;
    },
  };
}

export function mountGateCheckIns(api: Router, auth: ReturnType<typeof createAuth>, checkIns: ReturnType<typeof createGateCheckIns>) {
  const base = '/events/:eventId/check-ins';
  api.post(base, jsonRequired, async (req, res) => {
    const identity = auth.requireIdentity(req, true);
    auth.limitRequests('gate-check-in-reserve', identity, req.socket.remoteAddress ?? 'unknown', 30, 180, 'GATE_CHECK_IN_RATE_LIMITED');
    const eventId = parse(uuid, req.params.eventId);
    const { gate, qr } = parse(gateQrScanInput, req.body);
    const result = await checkIns.reserve(eventId, gate, qr, () => auth.requireIdentity(req, true).id);
    res.status(result.state === 'pending_redemption' ? 202 : 409).json(result);
  });
  api.get(`${base}/:checkInId`, (req, res) => {
    const identity = auth.requireIdentity(req);
    auth.limitRequests('gate-check-in-status', identity, req.socket.remoteAddress ?? 'unknown', 60, 300, 'GATE_CHECK_IN_RATE_LIMITED');
    res.json(checkIns.status(parse(uuid, req.params.eventId), parse(identifier, req.params.checkInId), identity.id));
  });
}
