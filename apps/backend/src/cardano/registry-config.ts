import type { DatabaseSync } from 'node:sqlite';
import type { EventRegistryData } from '../../../../packages/shared-types/cardano.ts';
import { createEventRegistration } from '../event-registration.ts';
import { requireRegistrablePrices } from '../events.ts';
import { ApiError } from '../http.ts';
import { cardanoRouteConflict, routePinStatus, studentDeploymentMatches } from '../purchase-route.ts';
import type { PurchaseApiOptions } from '../purchases.ts';
import { requireLivePurchaseRoute, type CardanoConfig } from './config.ts';

const unusedStudentField = '00'.repeat(32);

export function expectedRegistry(db: DatabaseSync, config: CardanoConfig, purchases: PurchaseApiOptions,
  eventId: string, organizerPkh: string): EventRegistryData {
  const event = db.prepare('SELECT resale_cap_bps, royalty_bps FROM events WHERE id = ?').get(eventId) as
    { resale_cap_bps: number; royalty_bps: number } | undefined;
  if (!event) throw new ApiError(404, 'EVENT_NOT_FOUND', 'Event is unavailable');
  requireRegistrablePrices(db, eventId);
  if (cardanoRouteConflict(db, eventId, config)) throw new ApiError(409, 'ROUTE_CONFLICT', 'Stored Cardano route requires reconciliation');
  const tiers = (db.prepare('SELECT id, price_lovelace, supply, student_only FROM ticket_tiers WHERE event_id = ? ORDER BY position')
    .all(eventId) as { id: string; price_lovelace: number; supply: number; student_only: number }[])
    .map((row) => ({ tierId: row.id, priceLovelace: row.price_lovelace, supply: row.supply, sold: 0, studentOnly: row.student_only === 1 }));

  const base = { eventId, organizerPkh, maxResaleBps: event.resale_cap_bps, royaltyBps: event.royalty_bps, tiers, consumedPermits: [] };
  if (!tiers.some((tier) => tier.studentOnly)) {
    return { ...base, sourceGenesisHash: unusedStudentField, sourceContractAddress: unusedStudentField, relayVerificationKey: unusedStudentField };
  }

  const { source, relay } = purchases;
  const registration = createEventRegistration(db, source).status(eventId);
  if (registration.state !== 'registered' || !registration.finalizedBlock ||
      !/^[0-9a-f]{64}$/.test(registration.finalizedBlock.hash) || !Number.isSafeInteger(registration.finalizedBlock.height) ||
      registration.finalizedBlock.height < 0 ||
      registration.steps.length !== tiers.length + 1 || !registration.steps.some((step) => step.tierId === null) ||
      !tiers.every((tier) => registration.steps.some((step) => step.tierId === tier.tierId && step.studentOnly === tier.studentOnly))) {
    throw new ApiError(409, 'MIDNIGHT_REGISTRATION_REQUIRED', 'Finalize the matching Midnight event and all tier settings first');
  }
  if (!source || !registration.source || registration.source.sourceNetwork !== source.sourceNetwork ||
      registration.source.sourceGenesisHash !== source.sourceGenesisHash ||
      registration.source.sourceContractAddress !== source.sourceContractAddress || !studentDeploymentMatches(db, source)) {
    throw new ApiError(409, 'CREDENTIAL_DEPLOYMENT_MISMATCH', 'Midnight registration and the configured issuer deployment differ');
  }
  if (!relay || !config.policyId) throw new ApiError(503, 'PURCHASES_DISABLED', 'The trusted purchase relay is unavailable');
  const pin = {
    sourceGenesisHash: source.sourceGenesisHash, sourceContractAddress: source.sourceContractAddress,
    destinationGenesisHash: config.destinationGenesisHash, destinationPolicyId: config.policyId, verificationKey: relay.verificationKey,
  };
  try {
    requireLivePurchaseRoute(config, pin);
  } catch {
    throw new ApiError(409, 'ROUTE_CONFLICT', 'The trusted relay key or configured Cardano route differs');
  }
  if (routePinStatus(db, eventId, pin) !== 'matching' || relay.eventRouteStatus(eventId) !== 'matching') {
    throw new ApiError(409, 'ROUTE_NOT_PINNED', 'Pin the finalized event to the configured relay route first');
  }
  return { ...base, sourceGenesisHash: pin.sourceGenesisHash, sourceContractAddress: pin.sourceContractAddress,
    relayVerificationKey: pin.verificationKey };
}

export function registryMatches(actual: EventRegistryData, expected: EventRegistryData) {
  const fields = ['eventId', 'organizerPkh', 'sourceGenesisHash', 'sourceContractAddress', 'relayVerificationKey',
    'maxResaleBps', 'royaltyBps'] as const;
  if (!fields.every((field) => actual[field] === expected[field]) || actual.tiers.length !== expected.tiers.length ||
      new Set(actual.tiers.map((tier) => tier.tierId)).size !== actual.tiers.length ||
      new Set(actual.consumedPermits).size !== actual.consumedPermits.length ||
      !actual.consumedPermits.every((permit) => /^[0-9a-f]{64}$/.test(permit))) return false;
  return expected.tiers.every((tier) => actual.tiers.some((read) => read.tierId === tier.tierId &&
    read.priceLovelace === tier.priceLovelace && read.supply === tier.supply && read.studentOnly === tier.studentOnly &&
    Number.isSafeInteger(read.sold) && read.sold >= 0 && read.sold <= tier.supply));
}
