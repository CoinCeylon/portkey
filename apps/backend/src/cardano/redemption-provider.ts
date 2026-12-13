import { resolveTxHash, type UTxO } from '@meshsdk/core';
import type { DatabaseSync } from 'node:sqlite';
import { CARDANO_PREPROD_CONFIRMATION_DEPTH } from '../../../../packages/shared-types/cardano.ts';
import { transaction } from '../db.ts';
import type { PurchaseApiOptions } from '../purchases.ts';
import type { PreparedRedemption, RedemptionBinding, TicketRedemptionProvider } from '../ticket-redemption.ts';
import { requireFreshOwnership, requireOwnershipAtLeast, type CardanoOwnershipPoint } from '../ticket-ownership.ts';
import { readStableCardano, requireCanonicalOutput, type CardanoChainPoint, type CardanoRedemptionEvidenceReader } from './blockfrost-evidence.ts';
import { requireMatchingRelayer, type CardanoConfig } from './config.ts';
import { createCardanoTicketReader, ownershipPoint, type FoundCardanoTicket } from './ownership-provider.ts';
import { externalRedemptionEvidence, hasConfirmationDepth, matchesPreparedEffects, transactionEvidence } from './redemption-effects.ts';
import { createRedemptionStore, type StoredRedemption } from './redemption-store.ts';
import { outRef, outRefKey, prepareRedemptionTransaction, redeemedTicketDatum, sameDatum, sameValue } from './redemption-transaction.ts';
import { isPureLovelaceUtxo, type BlockfrostLikeProvider, type RelayerWalletHandle, type SerialTaskQueue } from './relayer.ts';
import { relayerBusy } from './relayer-reservations.ts';

export const CARDANO_PREPARATION_TIMEOUT_MS = 12_000;

type Dependencies = {
  db: DatabaseSync; config: CardanoConfig; purchases: PurchaseApiOptions; evidence: CardanoRedemptionEvidenceReader;
  mesh: BlockfrostLikeProvider; relayer: RelayerWalletHandle; queue: SerialTaskQueue; now?: () => number;
};

function matchesReservation(ticket: FoundCardanoTicket, binding: RedemptionBinding) {
  return ticket.eventId === binding.eventId && ticket.tierId === binding.tierId;
}

function activeAndOwned(ticket: FoundCardanoTicket, binding: RedemptionBinding) {
  return matchesReservation(ticket, binding) && ticket.status === 'admissible' &&
    ticket.ownerPaymentKeyHash === binding.ownerPaymentKeyHash && ticket.data.authorizedHolderPkh === binding.ownerPaymentKeyHash;
}

function sameTicketInputs(ticket: FoundCardanoTicket, stored: StoredRedemption) {
  return outRefKey(outRef(ticket.referenceOutput)) === outRefKey(stored.referenceInput) &&
    outRefKey(outRef(ticket.userOutput)) === outRefKey(stored.userInput) &&
    ticket.referenceOutput.address === stored.scriptAddress && ticket.userOutput.address === stored.userAddress &&
    !!ticket.referenceOutput.inline_datum && sameDatum(redeemedTicketDatum(ticket.referenceOutput.inline_datum), stored.redeemedDatum) &&
    sameValue(ticket.referenceOutput.amount, stored.referenceAmount);
}

function hasFunding(available: UTxO[], stored: StoredRedemption, address: string) {
  const eligible = new Set(available.filter((u) => u.output.address === address && isPureLovelaceUtxo(u)).map((u) => outRefKey(u.input)));
  return [...stored.feeInputs, stored.collateral].every((input) => eligible.has(outRefKey(input)));
}

export function createCardanoTicketRedemptionProvider({
  db, config, purchases, evidence, mesh, relayer, queue, now = Date.now,
}: Dependencies): TicketRedemptionProvider {
  requireMatchingRelayer(config.relayerPkh, relayer.pkh);
  const reader = createCardanoTicketReader(db, config, purchases, evidence);
  const store = createRedemptionStore(db, now);

  function requireStored(binding: RedemptionBinding, transaction: PreparedRedemption) {
    const stored = store.get(binding, transaction);
    if (!reader.matchesRoute(binding.ticket) || !stored || stored.scriptAddress !== config.scriptAddress ||
        resolveTxHash(stored.signedTx) !== stored.transactionId) throw new Error('Stored redemption transaction is unavailable');
    return stored;
  }

  function checkPoint(binding: RedemptionBinding, point: CardanoOwnershipPoint, floor?: CardanoOwnershipPoint) {
    requireFreshOwnership(point, now());
    requireOwnershipAtLeast(point, binding.reservedOwnership);
    if (floor) requireOwnershipAtLeast(point, floor);
  }

  const view = <Result>(binding: RedemptionBinding, signal: AbortSignal, read: (tip: CardanoChainPoint) => Promise<Result>) => {
    if (!reader.matchesRoute(binding.ticket)) throw new Error('Cardano redemption route differs');
    return readStableCardano(evidence, signal, now, read);
  };

  return {
    async inspect(binding, signal) {
      try {
        const { result, tip, observedAtUnixMs } = await view(binding, signal, async (point) => {
          const ticket = await reader.readAt(binding.ticket, point, signal);
          if (ticket.state !== 'found') return { state: 'uncertain' } as const;
          if (!matchesReservation(ticket, binding)) return { state: 'ineligible', reason: 'ineligible' } as const;
          if (ticket.status === 'redeemed') {
            const proof = await externalRedemptionEvidence(evidence, ticket, point, signal);
            return proof ? { state: 'redeemed', evidence: proof } as const : { state: 'uncertain' } as const;
          }
          if (activeAndOwned(ticket, binding)) return { state: 'available', ownerPaymentKeyHash: binding.ownerPaymentKeyHash } as const;
          return { state: 'ineligible', reason: ticket.status === 'resale_locked' ? 'resale_locked' : 'ineligible' } as const;
        });
        if (result.state === 'uncertain') return { ...result, binding };
        const observation = ownershipPoint(tip, observedAtUnixMs);
        checkPoint(binding, observation);
        return { ...result, binding, observation };
      } catch {
        return { state: 'uncertain', binding };
      }
    },

    async prepare(binding, observation, signal) {
      return queue.enqueue(async () => {
        const { ends } = store.requireLease(binding, signal);
        const saved = store.get(binding);
        if (saved) {
          const prepared = store.envelope(binding, saved);
          requireStored(binding, prepared);
          return { binding, transaction: prepared };
        }
        if (relayerBusy(db, now())) throw new Error('A relayer transaction remains unresolved');
        const { result: ticket, tip, observedAtUnixMs } = await view(binding, signal, (point) => reader.readAt(binding.ticket, point, signal));
        const preparationPoint = ownershipPoint(tip, observedAtUnixMs);
        checkPoint(binding, preparationPoint, observation);
        if (ticket.state !== 'found' || !activeAndOwned(ticket, binding)) throw new Error('Ticket cannot be redeemed');
        const built = await prepareRedemptionTransaction({
          config, provider: mesh, relayer, binding, ticket, admissionEndsAt: ends, now, signal,
        });
        return { binding, transaction: store.persist(binding, { ...built, preparationPoint }, signal) };
      });
    },

    async submit(binding, prepared, observation, signal) {
      const reply = { binding, transactionId: prepared.transactionId };
      try {
        return await queue.enqueue(async () => {
          store.requireLease(binding, signal, prepared);
          const stored = requireStored(binding, prepared);
          const [{ result: ticket, tip, observedAtUnixMs }, funds] = await Promise.all([
            view(binding, signal, (point) => reader.readAt(binding.ticket, point, signal)), relayer.getUtxos(),
          ]);
          const current = ownershipPoint(tip, observedAtUnixMs);
          checkPoint(binding, current, observation);
          checkPoint(binding, current, stored.preparationPoint);
          if (ticket.state !== 'found' || !activeAndOwned(ticket, binding) || !sameTicketInputs(ticket, stored) ||
              !hasFunding(funds, stored, relayer.address)) return { state: 'uncertain', ...reply };
          signal.throwIfAborted();
          const ack = await transaction(db, () => {
            const { authorizationUntil } = store.requireLease(binding, signal, prepared);
            const remaining = authorizationUntil - now();
            if (remaining <= 0) throw new Error('Cardano submission authorization expired');
            // Initiate the abortable request while the SQLite write lock still fences the lease.
            const submissionSignal = AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
            submissionSignal.throwIfAborted();
            return evidence.broadcast(stored.signedTx, submissionSignal).catch(() => null);
          });
          return { state: ack === stored.transactionId ? 'submitted' : 'uncertain', ...reply };
        });
      } catch {
        return { state: 'uncertain', ...reply };
      }
    },

    async reconcile(binding, prepared, signal) {
      const reply = { binding, transactionId: prepared.transactionId };
      const stored = requireStored(binding, prepared);
      const { result, tip, observedAtUnixMs } = await view(binding, signal, async (point) => {
        const indexed = await evidence.transaction(stored.transactionId, signal);
        if (indexed) {
          await requireCanonicalOutput(evidence, indexed, point, signal);
          if (!hasConfirmationDepth(point, indexed.block_height)) return { state: 'awaiting_confirmation' } as const;
          if (!indexed.valid_contract) return { state: 'terminal_failure', reason: 'transaction_rejected' } as const;
          const effects = await evidence.transactionEffects(stored.transactionId, signal);
          if (!matchesPreparedEffects(indexed, effects, binding, stored)) return { state: 'uncertain' } as const;
          return { state: 'confirmed', evidence: transactionEvidence(indexed) } as const;
        }

        const ticket = await reader.readAt(binding.ticket, point, signal);
        if (ticket.state === 'unavailable') return { state: 'uncertain' } as const;
        if (ticket.state === 'found' && matchesReservation(ticket, binding) && ticket.status === 'redeemed') {
          if (ticket.referenceOutput.tx_hash === stored.transactionId) return { state: 'uncertain' } as const;
          const proof = await externalRedemptionEvidence(evidence, ticket, point, signal);
          return proof ? { state: 'external_redemption', evidence: proof } as const : { state: 'uncertain' } as const;
        }
        if (point.time * 1000 >= stored.validUntilUnixMs && point.height >= CARDANO_PREPROD_CONFIRMATION_DEPTH - 1 &&
            ticket.state === 'found' && outRefKey(outRef(ticket.referenceOutput)) === outRefKey(stored.referenceInput)) {
          const height = point.height - CARDANO_PREPROD_CONFIRMATION_DEPTH + 1;
          const mature = height === point.height ? point : await evidence.blockAt(height, signal);
          if (mature.height === height && mature.time <= point.time && mature.time * 1000 >= stored.validUntilUnixMs) {
            return { state: 'terminal_failure', reason: 'transaction_expired' } as const;
          }
        }
        if (now() >= stored.validUntilUnixMs || !store.admissionOpen(binding) || ticket.state !== 'found' ||
            !activeAndOwned(ticket, binding) || !sameTicketInputs(ticket, stored)) return { state: 'not_visible' } as const;
        if (!hasFunding(await relayer.getUtxos(), stored, relayer.address)) return { state: 'not_visible' } as const;
        return { state: 'safe_to_submit', ownerPaymentKeyHash: binding.ownerPaymentKeyHash } as const;
      });
      const observation = ownershipPoint(tip, observedAtUnixMs);
      checkPoint(binding, observation, stored.preparationPoint);
      if (result.state === 'safe_to_submit' && (now() >= stored.validUntilUnixMs || !store.admissionOpen(binding))) {
        return { state: 'not_visible', ...reply, observation };
      }
      return { ...result, ...reply, observation };
    },
  };
}
