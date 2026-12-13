import type { DatabaseSync } from 'node:sqlite';
import type { PurchaseAuthorizationV1 } from '../../../packages/shared-types/purchase-permit.ts';

export type PurchaseSource = {
  sourceNetwork: 'undeployed1';
  sourceGenesisHash: string;
  sourceContractAddress: string;
};
export type PurchaseRelayRoute = Pick<PurchaseAuthorizationV1,
  'sourceGenesisHash' | 'sourceContractAddress' | 'destinationGenesisHash' | 'destinationPolicyId'>;
export type PurchaseRoutePin = PurchaseRelayRoute & { verificationKey: string };
export type PinnedRouteStatus = 'missing' | 'matching' | 'conflict';

export function purchaseDeployment(source: PurchaseSource) {
  return `${source.sourceNetwork}:${source.sourceGenesisHash}:${source.sourceContractAddress}`;
}

export function studentDeploymentMatches(db: DatabaseSync, source: PurchaseSource) {
  return db.prepare('SELECT deployment FROM student_credential_configuration WHERE singleton = 1')
    .get()?.deployment === purchaseDeployment(source);
}

export function routePinStatus(db: DatabaseSync, eventId: string, expected: PurchaseRoutePin): PinnedRouteStatus {
  const row = db.prepare('SELECT * FROM purchase_relay_events WHERE event_id = ?').get(eventId);
  if (!row) return 'missing';
  return row.source_genesis_hash === expected.sourceGenesisHash && row.source_contract_address === expected.sourceContractAddress &&
    row.destination_genesis_hash === expected.destinationGenesisHash && row.destination_policy_id === expected.destinationPolicyId &&
    row.verification_key === expected.verificationKey ? 'matching' : 'conflict';
}

export function cardanoRouteConflict(db: DatabaseSync, eventId: string, route: {
  destinationGenesisHash: string;
  policyId: string | null;
  relayVerificationKey?: string;
}) {
  const row = db.prepare('SELECT destination_genesis_hash, destination_policy_id, verification_key FROM purchase_relay_events WHERE event_id = ?')
    .get(eventId);
  return !!row && (row.destination_genesis_hash !== route.destinationGenesisHash ||
    row.destination_policy_id !== route.policyId || row.verification_key !== route.relayVerificationKey);
}

export function insertRoutePin(db: DatabaseSync, eventId: string, pin: PurchaseRoutePin) {
  db.prepare(`
    INSERT INTO purchase_relay_events (event_id, source_genesis_hash, source_contract_address,
      destination_genesis_hash, destination_policy_id, verification_key)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING
  `).run(eventId, pin.sourceGenesisHash, pin.sourceContractAddress, pin.destinationGenesisHash,
    pin.destinationPolicyId, pin.verificationKey);
}

// Public fixture identifiers used in the B5.1–B5.3 examples. These cannot enter the managed purchase path.
const testGenesisHash = '909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaf';
const testPolicyId = 'b0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacb';
const testVerificationKey = '7c6a8c31644689c63e188e15374ea84527b8b3fa0733b8a264fad01eac49fcea';
const testBuyerHashes = new Set(['11'.repeat(28), '22'.repeat(28),
  '303132333435363738393a3b3c3d3e3f404142434445464748494a4b']);

export function usesFixtureRoute(pin: PurchaseRoutePin) {
  return pin.destinationGenesisHash === testGenesisHash || pin.destinationPolicyId === testPolicyId ||
    pin.verificationKey === testVerificationKey;
}

export function isFixtureDestination(route: PurchaseRelayRoute) {
  return route.destinationGenesisHash === testGenesisHash && route.destinationPolicyId === testPolicyId;
}

export function usesFixtureBuyer(buyerPaymentKeyHash: string) {
  return testBuyerHashes.has(buyerPaymentKeyHash);
}
