import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Router } from 'express';
import { z } from 'zod';
import type { GateCheckInConflict, GateCheckInInfo, GateRedemptionFailure } from '../../../packages/shared-types/gate-checkin.ts';
import type { createAuth } from './auth.ts';
import { transaction } from './db.ts';
import { uuid } from './events.ts';
import { gateQrScanInput, type createGateQrValidator } from './gate-qr.ts';
import { ApiError, jsonRequired, parse } from './http.ts';
import type { createStaff } from './staff.ts';

const identifier = z.string().regex(/^[0-9a-f]{64}$/);

type StatusRow = Omit<GateCheckInInfo, 'transactionId' | 'submissionStartedAtUnixMs' | 'confirmation' | 'failure'> & {
  prepared_tx_id: string | null;
  submission_started_at: number | null;
  confirmed_tx_id: string | null;
  confirmed_height: number | null;
  confirmed_hash: string | null;
  confirmations: number | null;
  failure: GateRedemptionFailure | null;
};

function publicStatus(row: StatusRow): GateCheckInInfo {
  const { checkInId, eventId, tierId, gate, createdAtUnixMs, state } = row;
  const status: GateCheckInInfo = { checkInId, eventId, tierId, gate, createdAtUnixMs, state };
  if (row.prepared_tx_id !== null) status.transactionId = row.prepared_tx_id;
  if (row.submission_started_at !== null) status.submissionStartedAtUnixMs = row.submission_started_at;
  if (row.failure !== null) status.failure = row.failure;
  if (row.confirmed_tx_id !== null && row.confirmed_height !== null && row.confirmed_hash !== null && row.confirmations !== null) {
    status.confirmation = { transactionId: row.confirmed_tx_id, blockHeight: row.confirmed_height,
      blockHash: row.confirmed_hash, confirmations: row.confirmations };
  }
  return status;
}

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
  const readStatus = `
    SELECT c.id AS checkInId, c.event_id AS eventId, c.tier_id AS tierId, c.gate, c.created_at AS createdAtUnixMs,
      COALESCE(r.state, c.state) AS state, r.prepared_tx_id, r.submission_started_at, r.confirmed_tx_id,
      r.confirmed_height, r.confirmed_hash, r.confirmations, r.failure
    FROM gate_checkins c LEFT JOIN gate_redemptions r ON r.check_in_id = c.id
  `;
  const byTicket = db.prepare(`${readStatus} WHERE c.destination_genesis_hash = ? AND c.policy_id = ? AND c.asset_name_hex = ?`);
  const byId = db.prepare(`${readStatus} WHERE c.event_id = ? AND c.id = ?`);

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

        const existing = byTicket.get(destinationGenesisHash, policyId, assetNameHex) as StatusRow | undefined;
        if (!existing) throw new Error('Unable to persist gate check-in');
        const assignment = staff.scannerEvent(scannerId, eventId);
        if (existing.eventId !== eventId || (assignment.gate !== null && assignment.gate !== existing.gate)) {
          return { state: 'reservation_exists' };
        }
        return { state: 'reservation_exists', reservation: publicStatus(existing) };
      });
    },

    status(eventId: string, checkInId: string, scannerId: string): GateCheckInInfo {
      const assignment = staff.scannerEvent(scannerId, eventId);
      const existing = byId.get(eventId, checkInId) as StatusRow | undefined;
      if (!existing || (assignment.gate !== null && assignment.gate !== existing.gate)) {
        throw new ApiError(404, 'GATE_CHECK_IN_NOT_FOUND', 'Check-in reservation is unavailable');
      }
      return publicStatus(existing);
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
