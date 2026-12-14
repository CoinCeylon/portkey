import { CARDANO_PREPROD_CONFIRMATION_DEPTH } from '../../../../packages/shared-types/cardano.ts';
import type { DatabaseSync } from 'node:sqlite';
import { cst, deserializeDatum } from '@meshsdk/core';
import { z } from 'zod';
import { CIP68_REF_PREFIX, CIP68_USER_PREFIX } from '../../../../packages/sdk/cardano/blueprint.ts';
import { decodeTicketRefDatum, type PlutusDataJson } from '../../../../packages/sdk/cardano/datum.ts';
import { parseCardanoPaymentAddress } from '../cardano-address.ts';
import { uuid } from '../events.ts';
import type { GateSessionOptions } from '../gate-sessions.ts';
import type { PurchaseApiOptions } from '../purchases.ts';
import { CARDANO_READ_DEADLINE_MS, policyIdSchema, type CardanoOwnershipPoint, type TicketOwnershipObservation, type TicketOwnershipProvider } from '../ticket-ownership.ts';
import { readStableCardano, requireCanonicalOutput, singletonAsset, type CardanoChainPoint, type CardanoEvidenceReader } from './blockfrost-evidence.ts';
import { CARDANO_PREPROD_GENESIS_HASH, type CardanoConfig } from './config.ts';
import { expectedRegistry } from './registry-config.ts';
import { readRegistryAt, registryOrganizer } from './registry.ts';

const ticketState = z.strictObject({
  eventId: uuid,
  tierId: uuid,
  faceValueLovelace: z.int().nonnegative(),
  maxResaleBps: z.int().min(10_000).max(15_000),
  royaltyBps: z.int().min(0).max(5_000),
  organizerPkh: policyIdSchema,
  authorizedHolderPkh: policyIdSchema,
  studentOnly: z.boolean(),
  status: z.enum(['active', 'listed', 'redeemed']),
  askPriceLovelace: z.int().positive().optional(),
});
type Found = Extract<TicketOwnershipObservation, { state: 'found' }>;
const unavailable = { state: 'unavailable' } as const;

export function cardanoOutputPaymentKey(address: string) {
  const parsed = cst.Address.fromBech32(address);
  if (!address.startsWith('addr_test1') || parsed.toBech32() !== address) {
    throw new Error('Cardano ticket output address is outside the supported testnet');
  }
  return parseCardanoPaymentAddress(parsed.toBytes())?.paymentKeyHash ?? null;
}

type TicketIdentity = Parameters<TicketOwnershipProvider['readTicket']>[0];

export const ownershipPoint = (tip: CardanoChainPoint, observedAtUnixMs: number): CardanoOwnershipPoint =>
  ({ blockHeight: tip.height, blockHash: tip.hash, observedAtUnixMs });

export function createCardanoTicketReader(
  db: DatabaseSync, config: CardanoConfig, purchases: PurchaseApiOptions, evidence: CardanoEvidenceReader,
) {
  const historical = db.prepare('SELECT 1 FROM cardano_gate_redemptions WHERE asset_id = ?');
  const { policyId, scriptAddress, destinationGenesisHash } = config;

  function matchesRoute(ticket: TicketIdentity) {
    return !!policyId && !!scriptAddress && destinationGenesisHash === CARDANO_PREPROD_GENESIS_HASH &&
      ticket.destinationGenesisHash === destinationGenesisHash && ticket.policyId === policyId &&
      ticket.assetNameHex.startsWith(CIP68_USER_PREFIX) && /^[0-9a-f]{64}$/.test(ticket.assetNameHex);
  }

  async function readAt(ticket: TicketIdentity, point: CardanoChainPoint, deadline: AbortSignal) {
    deadline.throwIfAborted();
    if (!policyId || !scriptAddress || !matchesRoute(ticket)) return unavailable;
    const suffix = ticket.assetNameHex.slice(CIP68_USER_PREFIX.length);
    const userUnit = policyId + ticket.assetNameHex;
    const referenceUnit = policyId + CIP68_REF_PREFIX + suffix;
    const [users, references] = await Promise.all([evidence.assetUtxos(userUnit, deadline), evidence.assetUtxos(referenceUnit, deadline)]);
    const userOutput = singletonAsset(users, userUnit);
    const referenceOutput = singletonAsset(references, referenceUnit);
    const outputs = [userOutput, referenceOutput].filter((output) => output !== null);
    await Promise.all(outputs.map((output) => requireCanonicalOutput(evidence, output, point, deadline)));
    if (!userOutput || !referenceOutput) return { state: 'unknown' } as const;
    if (referenceOutput.address !== scriptAddress || !referenceOutput.inline_datum) return unavailable;
    const reference = decodeTicketRefDatum(deserializeDatum<PlutusDataJson>(referenceOutput.inline_datum));
    const data = ticketState.parse(reference.extra);
    if (reference.version !== 1) return unavailable;

    deadline.throwIfAborted();
    const organizer = registryOrganizer(db, config, data.eventId);
    if (!organizer) return unavailable;
    const expected = expectedRegistry(db, config, purchases, data.eventId, organizer);
    const tier = expected.tiers.find((entry) => entry.tierId === data.tierId);
    if (!tier || tier.studentOnly !== data.studentOnly || tier.priceLovelace !== data.faceValueLovelace ||
        expected.maxResaleBps !== data.maxResaleBps || expected.royaltyBps !== data.royaltyBps ||
        organizer !== data.organizerPkh) return unavailable;
    const registry = await readRegistryAt(evidence, { policyId, scriptAddress }, data.eventId, expected, point, deadline);
    if (registry.state !== 'confirmed') return unavailable;

    // A delist or secondary purchase can be newer than the registry itself.
    if (data.status === 'active' && outputs.some(output =>
      point.height - output.block_height + 1 < CARDANO_PREPROD_CONFIRMATION_DEPTH)) return unavailable;
    const ownerPaymentKeyHash = cardanoOutputPaymentKey(userOutput.address);
    let status: Found['status'];
    switch (data.status) {
      case 'listed':
        if (userOutput.address !== scriptAddress || userOutput.tx_hash !== referenceOutput.tx_hash ||
            userOutput.output_index !== referenceOutput.output_index) return unavailable;
        status = 'resale_locked';
        break;
      case 'redeemed': status = 'redeemed'; break;
      case 'active': status = ownerPaymentKeyHash === data.authorizedHolderPkh ? 'admissible' : 'ineligible'; break;
    }
    return { state: 'found', eventId: data.eventId, tierId: data.tierId, ownerPaymentKeyHash, status,
      userOutput, referenceOutput, userUnit, referenceUnit, data } as const;
  }

  return {
    matchesRoute,
    async readAt(ticket: TicketIdentity, point: CardanoChainPoint, signal: AbortSignal) {
      const result = await readAt(ticket, point, signal);
      signal.throwIfAborted();
      if (result.state !== 'unavailable' && (result.state !== 'found' || result.status !== 'redeemed') &&
          historical.get(ticket.assetNameHex.slice(CIP68_USER_PREFIX.length))) return unavailable;
      return result;
    },
  };
}

export type CardanoTicketReader = ReturnType<typeof createCardanoTicketReader>;
export type FoundCardanoTicket = Extract<Awaited<ReturnType<CardanoTicketReader['readAt']>>, { state: 'found' }>;

export function createCardanoTicketOwnershipProvider(
  db: DatabaseSync, config: CardanoConfig, purchases: PurchaseApiOptions, evidence: CardanoEvidenceReader, now = Date.now,
): TicketOwnershipProvider {
  const reader = createCardanoTicketReader(db, config, purchases, evidence);
  return {
    async readTicket(ticket, signal) {
      if (signal.aborted || !reader.matchesRoute(ticket)) return unavailable;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(CARDANO_READ_DEADLINE_MS)]);
      try {
        const { result, tip, observedAtUnixMs } = await readStableCardano(evidence, deadline, now,
          (point) => reader.readAt(ticket, point, deadline));
        if (result.state === 'unavailable') return result;
        const identity = { ticket: { ...ticket }, observation: ownershipPoint(tip, observedAtUnixMs) };
        if (result.state === 'unknown') return { ...result, ...identity };
        const { eventId, tierId, ownerPaymentKeyHash, status } = result;
        return { state: 'found', eventId, tierId, ownerPaymentKeyHash, status, ...identity };
      } catch {
        return unavailable;
      }
    },
  };
}

export function cardanoGateSessions(db: DatabaseSync, config: CardanoConfig, purchases: PurchaseApiOptions,
  evidence: CardanoEvidenceReader | undefined): GateSessionOptions | undefined {
  if (!evidence || !config.policyId || !config.scriptAddress || config.destinationGenesisHash !== CARDANO_PREPROD_GENESIS_HASH) return;
  return {
    route: { policyId: config.policyId, destinationGenesisHash: config.destinationGenesisHash },
    ownershipProvider: createCardanoTicketOwnershipProvider(db, config, purchases, evidence),
  };
}
