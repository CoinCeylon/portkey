import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { transaction } from './db.ts';
import { requireEventOwner, requireRegistrablePrices } from './events.ts';
import { ApiError } from './http.ts';

import {
  insertRoutePin, routePinStatus, studentDeploymentMatches, usesFixtureRoute, type PurchaseRoutePin, type PurchaseSource,
} from './purchase-route.ts';

export type { PurchaseSource } from './purchase-route.ts';

type Block = { height: number; hash: string };
type State = 'pending' | 'unavailable' | 'conflict' | 'registered';
type Registration = {
  state: State;
  source_network: string;
  source_genesis_hash: string;
  source_contract_address: string;
  finalized_block_height: number | null;
  finalized_block_hash: string | null;
};
type Step = { step_id: string; student_only: 0 | 1 | null; tx_id: string | null };
export type RegistrationInspection = {
  block: Block;
  eventRegistered: boolean;
  tiers: ReadonlyMap<string, boolean>;
};
export type EventRegistrationIssuer = {
  inspect(eventId: string, tierIds: readonly string[]): Promise<RegistrationInspection>;
  submit(eventId: string, tier?: { id: string; studentOnly: boolean }): Promise<string>;
};

const retryWindow = 17 * 60_000; // 900-second SDK transaction TTL plus finality/indexer time.

export function registrationRow(db: DatabaseSync, eventId: string) {
  return db.prepare('SELECT * FROM event_midnight_registrations WHERE event_id = ?').get(eventId) as Registration | undefined;
}

export function matchesPurchaseSource(row: Registration, source: PurchaseSource) {
  return row.source_network === source.sourceNetwork && row.source_genesis_hash === source.sourceGenesisHash &&
    row.source_contract_address === source.sourceContractAddress;
}

export function createEventRegistration(db: DatabaseSync, source?: PurchaseSource) {
  const stepsQuery = db.prepare('SELECT step_id, student_only, tx_id FROM event_midnight_registration_steps WHERE event_id = ? ORDER BY step_id');
  const steps = (id: string) => stepsQuery.all(id) as Step[];
  function status(id: string) {
    const row = registrationRow(db, id);
    return {
      eventId: id,
      state: row?.state ?? 'unregistered' as const,
      source: row ? {
        sourceNetwork: row.source_network, sourceGenesisHash: row.source_genesis_hash,
        sourceContractAddress: row.source_contract_address,
      } : null,
      finalizedBlock: row?.finalized_block_height != null && row.finalized_block_hash ?
        { height: row.finalized_block_height, hash: row.finalized_block_hash } : null,
      steps: steps(id).map((step) => ({
        tierId: step.step_id === 'event' ? null : step.step_id,
        studentOnly: step.student_only === null ? null : Boolean(step.student_only),
        txId: step.tx_id,
      })),
    };
  }

  function request(id: string, ownerId: string) {
    return transaction(db, () => {
      requireEventOwner(db, id, ownerId);
      if (!source) throw new ApiError(503, 'REGISTRATION_DISABLED', 'Midnight registration is unavailable');
      const prior = registrationRow(db, id);
      const relayPin = db.prepare('SELECT source_genesis_hash, source_contract_address FROM purchase_relay_events WHERE event_id = ?').get(id);
      if ((prior && !matchesPurchaseSource(prior, source)) ||
          (relayPin && (relayPin.source_genesis_hash !== source.sourceGenesisHash ||
            relayPin.source_contract_address !== source.sourceContractAddress))) {
        throw new ApiError(409, 'REGISTRATION_SOURCE_CONFLICT', 'This event is pinned to a different Midnight source');
      }
      if (!studentDeploymentMatches(db, source)) {
        throw new ApiError(409, 'CREDENTIAL_DEPLOYMENT_MISMATCH', 'Student issuance must use this Midnight deployment');
      }
      if (!prior) {
        requireRegistrablePrices(db, id);
        db.prepare(`
          INSERT INTO event_midnight_registrations (event_id, source_network, source_genesis_hash, source_contract_address, state)
          VALUES (?, ?, ?, ?, 'pending')
        `).run(id, source.sourceNetwork, source.sourceGenesisHash, source.sourceContractAddress);
        db.prepare('INSERT INTO event_midnight_registration_steps (event_id, step_id) VALUES (?, ?)').run(id, 'event');
        db.prepare(`
          INSERT INTO event_midnight_registration_steps (event_id, step_id, student_only)
          SELECT event_id, id, student_only FROM ticket_tiers WHERE event_id = ?
        `).run(id);
      }
      return status(id);
    });
  }

  function pinRoute(id: string, pin: PurchaseRoutePin) {
    transaction(db, () => {
      const row = registrationRow(db, id);
      if (!row) throw new ApiError(404, 'REGISTRATION_NOT_REQUESTED', 'The event owner must request registration');
      if (!source || !matchesPurchaseSource(row, source) || pin.sourceGenesisHash !== source.sourceGenesisHash ||
          pin.sourceContractAddress !== source.sourceContractAddress || routePinStatus(db, id, pin) === 'conflict') {
        throw new ApiError(409, 'ROUTE_CONFLICT', 'Use the original pinned purchase route');
      }
      if (!studentDeploymentMatches(db, source)) {
        throw new ApiError(409, 'CREDENTIAL_DEPLOYMENT_MISMATCH', 'Student issuance must use this Midnight deployment');
      }
      if (usesFixtureRoute(pin)) throw new ApiError(409, 'FIXTURE_PURCHASE_ROUTE', 'Use the agreed Cardano deployment and relay key');
      insertRoutePin(db, id, pin);
    });
  }

  async function register(id: string, issuer: EventRegistrationIssuer) {
    const row = registrationRow(db, id);
    if (!row) throw new ApiError(404, 'REGISTRATION_NOT_REQUESTED', 'The event owner must request registration');
    if (!source || !matchesPurchaseSource(row, source)) {
      throw new ApiError(409, 'REGISTRATION_SOURCE_CONFLICT', 'This event is pinned to a different Midnight source');
    }
    if (!studentDeploymentMatches(db, source)) {
      throw new ApiError(409, 'CREDENTIAL_DEPLOYMENT_MISMATCH', 'Student issuance must use this Midnight deployment');
    }
    if (row.state === 'registered' || row.state === 'conflict') return status(id);
    const snapshot = steps(id);
    const tiers = snapshot.filter((step) => step.step_id !== 'event');
    const eventStep = snapshot.find((step) => step.step_id === 'event');
    if (!eventStep || !tiers.length) throw new Error('Incomplete registration snapshot');
    const mark = db.prepare(`
      UPDATE event_midnight_registrations SET state = ?, finalized_block_height = ?, finalized_block_hash = ?
      WHERE event_id = ? AND state NOT IN ('registered', 'conflict')
    `);
    const reserve = db.prepare(`
      UPDATE event_midnight_registration_steps SET attempt_id = ?, retry_after = ?
      WHERE event_id = ? AND step_id = ? AND retry_after <= ?
      AND EXISTS (SELECT 1 FROM event_midnight_registrations r
        WHERE r.event_id = ? AND r.state IN ('pending', 'unavailable'))
    `);
    const saveTx = db.prepare(`
      UPDATE event_midnight_registration_steps SET tx_id = ?, retry_after = ?
      WHERE event_id = ? AND step_id = ? AND attempt_id = ?
    `);
    const extendRetry = db.prepare(`
      UPDATE event_midnight_registration_steps SET retry_after = ?
      WHERE event_id = ? AND step_id = ? AND attempt_id = ?
    `);

    let waitingUntil = 0;
    try {
      for (;;) {
        const observed = await issuer.inspect(id, tiers.map((tier) => tier.step_id));
        if (!Number.isSafeInteger(observed.block.height) || observed.block.height < 0 ||
            !/^[a-f0-9]{64}$/.test(observed.block.hash)) throw new Error('Invalid finalized block');
        if (tiers.some((tier) => observed.tiers.has(tier.step_id) &&
            observed.tiers.get(tier.step_id) !== Boolean(tier.student_only))) {
          mark.run('conflict', null, null, id);
          break;
        }
        const missing = observed.eventRegistered ? tiers.find((tier) => !observed.tiers.has(tier.step_id)) : eventStep;
        if (!missing) {
          mark.run('registered', observed.block.height, observed.block.hash, id);
          break;
        }
        const time = Date.now();
        const token = randomUUID();
        if (reserve.run(token, time + retryWindow, id, missing.step_id, time, id).changes) {
          mark.run('pending', null, null, id);
          const tier = missing.step_id === 'event' ? undefined : { id: missing.step_id, studentOnly: Boolean(missing.student_only) };
          let txId;
          try {
            txId = await issuer.submit(id, tier);
          } catch (error) {
            extendRetry.run(Date.now() + retryWindow, id, missing.step_id, token);
            throw error;
          }
          saveTx.run(txId, Date.now() + retryWindow, id, missing.step_id, token);
          waitingUntil = Date.now() + 60_000;
        } else {
          if (time >= waitingUntil) break;
          await delay(2_000);
        }
      }
    } catch {
      mark.run('unavailable', null, null, id);
    }
    return status(id);
  }

  return { status, request, pinRoute, register };
}
