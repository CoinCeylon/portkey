import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { deserializeDatum } from '@meshsdk/core';
import { blake2b } from '@noble/hashes/blake2.js';
import { CARDANO_PREPROD_CONFIRMATION_DEPTH, type EventRegistryData } from '../../../../packages/shared-types/cardano.ts';
import { decodeEventRegistryDatum, deriveRegistryBeaconName, type PlutusDataJson } from '../../../../packages/sdk/cardano/datum.ts';
import { parseCardanoPaymentAddress } from '../cardano-address.ts';
import { transaction } from '../db.ts';
import { requireEventOwner } from '../events.ts';
import { ApiError } from '../http.ts';
import { cardanoRouteConflict, usesFixtureBuyer } from '../purchase-route.ts';
import type { PurchaseApiOptions } from '../purchases.ts';
import { withCardanoDeadline } from '../ticket-ownership.ts';
import { readStableCardano, requireCanonicalOutput, singletonAsset, type CardanoChainPoint, type CardanoEvidenceReader } from './blockfrost-evidence.ts';
import { buildExplorerTxUrl, type CardanoConfig } from './config.ts';
import type { CardanoChainClient } from './queries.ts';
import { expectedRegistry, registryMatches } from './registry-config.ts';
import type { SerialTaskQueue } from './relayer.ts';
import { relayerBusy } from './relayer-reservations.ts';

type State = 'preparing' | 'prepared' | 'submitting' | 'submitted' | 'uncertain' | 'confirmed' | 'conflict';
type Local = { policy_id: string; script_address: string; organizer_pkh: string; tx_hash: string; created_at: number };
type Attempt = Omit<Local, 'tx_hash'> & {
  state: State;
  tx_hash: string | null;
  signed_tx: string | null;
  registry_json: string;
  lease_until: number | null;
};
type RegistryOutput = { txHash: string; outputIndex: number; lovelace: string; datum: EventRegistryData; beaconUnit: string };
type ChainView = { state: 'unregistered' | 'submitted' | 'conflict' } | { state: 'confirmed'; onChain: RegistryOutput };
type PublicState = ChainView['state'] | 'unavailable' | 'uncertain';
export type PreparedRegistry = { txHash: string; signedTx: string };

const hash = /^[0-9a-f]{64}$/;
const leaseMs = 60_000;
const beaconFor = (policyId: string, eventId: string) =>
  policyId + deriveRegistryBeaconName((data) => blake2b(data, { dkLen: 32 }), eventId);

export async function readRegistryAt(reader: CardanoEvidenceReader, route: { policyId: string; scriptAddress: string },
  eventId: string, expected: EventRegistryData | null, tip: CardanoChainPoint, signal: AbortSignal): Promise<ChainView> {
  const beaconUnit = beaconFor(route.policyId, eventId);
  const outputs = await reader.assetUtxos(beaconUnit, signal);
  let output;
  try { output = singletonAsset(outputs, beaconUnit); }
  catch { return { state: 'conflict' }; }
  if (!output) return { state: await reader.assetExists(beaconUnit, signal) ? 'conflict' : 'unregistered' };
  await requireCanonicalOutput(reader, output, tip, signal);
  const lovelace = output.amount.find(({ unit }) => unit === 'lovelace')?.quantity;
  if (!expected || output.address !== route.scriptAddress || !output.inline_datum || !lovelace) return { state: 'conflict' };
  let datum;
  try { datum = decodeEventRegistryDatum(deserializeDatum<PlutusDataJson>(output.inline_datum)); }
  catch { return { state: 'conflict' }; }
  if (!registryMatches(datum, expected)) return { state: 'conflict' };
  if (tip.height - output.block_height + 1 < CARDANO_PREPROD_CONFIRMATION_DEPTH) return { state: 'submitted' };
  return { state: 'confirmed', onChain: { txHash: output.tx_hash, outputIndex: output.output_index, lovelace, datum, beaconUnit } };
}

export function registryOrganizer(db: DatabaseSync, config: CardanoConfig, eventId: string) {
  const row = db.prepare(`
    SELECT policy_id, script_address, organizer_pkh FROM event_cardano_registry_attempts WHERE event_id = ?
    UNION ALL SELECT policy_id, script_address, organizer_pkh FROM event_cardano_registries WHERE event_id = ?
  `).all(eventId, eventId);
  const organizer = row[0]?.organizer_pkh;
  if (typeof organizer !== 'string' || !/^[0-9a-f]{56}$/.test(organizer) ||
      row.some((entry) => entry.policy_id !== config.policyId || entry.script_address !== config.scriptAddress ||
        entry.organizer_pkh !== organizer)) return null;
  return organizer;
}

export function createCardanoRegistry(db: DatabaseSync, config: CardanoConfig, purchases: PurchaseApiOptions,
  evidence: CardanoEvidenceReader | undefined, client: CardanoChainClient | null, queue: SerialTaskQueue,
  prepare: ((datum: EventRegistryData) => Promise<PreparedRegistry>) | undefined, now: () => number) {
  const { policyId, scriptAddress } = config;
  const localQuery = db.prepare('SELECT * FROM event_cardano_registries WHERE event_id = ?');
  const attemptQuery = db.prepare('SELECT * FROM event_cardano_registry_attempts WHERE event_id = ?');
  // The datum commits to the payment key only. Retain the exact address the
  // organizer signed, including the stake credential for a base address.
  const payoutQuery = db.prepare(`
    SELECT j.address_hex FROM event_registration_jobs j
    JOIN events e ON e.id = j.event_id AND e.owner_id = j.owner_id
    WHERE j.event_id = ? AND j.organizer_pkh = ? AND j.phase = 'confirmed'
  `);
  const local = (eventId: string) => localQuery.get(eventId) as Local | undefined;
  const attempt = (eventId: string) => attemptQuery.get(eventId) as Attempt | undefined;
  const saveLocal = db.prepare(`
    INSERT INTO event_cardano_registries (event_id, policy_id, script_address, organizer_pkh, tx_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING
  `);

  function view(eventId: string, state: PublicState, onChain?: RegistryOutput) {
    const row = local(eventId);
    const pkh = onChain?.datum.organizerPkh;
    const address = state === 'confirmed' && pkh && row?.organizer_pkh === pkh &&
      !/^0+$/.test(pkh) && !usesFixtureBuyer(pkh) ? payoutQuery.get(eventId, pkh)?.address_hex : null;
    const organizerAddressHex = typeof address === 'string' &&
      parseCardanoPaymentAddress(address)?.paymentKeyHash === pkh ? address : null;
    const submitted = attempt(eventId)?.tx_hash ?? row?.tx_hash ?? null;
    return { eventId, state, registered: state === 'confirmed', txHash: submitted,
      local: row ? { policyId: row.policy_id, scriptAddress: row.script_address, organizerPkh: row.organizer_pkh, organizerAddressHex,
        txHash: row.tx_hash, explorerUrl: buildExplorerTxUrl(config.explorerBaseUrl, row.tx_hash), createdAt: row.created_at } : null,
      onChain: onChain ?? null };
  }

  async function inspect(eventId: string, expected: EventRegistryData | null) {
    if (!evidence || !policyId || !scriptAddress) throw new ApiError(503, 'CARDANO_PROVIDER_UNAVAILABLE', 'Cardano Preprod evidence is unavailable');
    try {
      const { result } = await withCardanoDeadline((signal) => readStableCardano(evidence, signal, now,
        (tip) => readRegistryAt(evidence, { policyId, scriptAddress }, eventId, expected, tip, signal)));
      const prior = attempt(eventId);
      if (result.state === 'confirmed' && prior?.tx_hash && result.onChain.txHash !== prior.tx_hash) {
        const expectedTx = prior.tx_hash;
        if (!client) throw new Error('Cardano transaction evidence is unavailable');
        const initial = await withCardanoDeadline(() => client.fetchTxInfo(expectedTx), 4_000);
        if (initial.state !== 'confirmed') return { state: 'conflict' } as const;
      }
      return result;
    } catch {
      throw new ApiError(503, 'CARDANO_PROVIDER_UNAVAILABLE', 'Cardano Preprod evidence is unavailable');
    }
  }

  function settled(eventId: string, organizer: string, output: RegistryOutput) {
    return transaction(db, () => {
      const prior = attempt(eventId);
      if (((prior || local(eventId)) && registryOrganizer(db, config, eventId) !== organizer) ||
          !registryMatches(output.datum, expectedRegistry(db, config, purchases, eventId, organizer))) {
        throw new ApiError(409, 'REGISTRY_CONFLICT', 'Registry bindings changed while reading Cardano');
      }
      if (!local(eventId)) saveLocal.run(eventId, policyId, scriptAddress, organizer, prior?.tx_hash ?? output.txHash, now());
      if (prior && prior.state !== 'confirmed') {
        db.prepare(`UPDATE event_cardano_registry_attempts SET state = 'confirmed', lease_token = NULL, lease_until = NULL,
          updated_at = ? WHERE event_id = ?`).run(now(), eventId);
      }
      return view(eventId, 'confirmed', output);
    });
  }

  function trackedState(eventId: string, chain: ChainView): PublicState {
    if (chain.state !== 'unregistered') return chain.state;
    const row = attempt(eventId);
    if (row?.state === 'conflict' || row?.state === 'confirmed') return 'conflict';
    if (row?.state === 'uncertain' || row?.state === 'submitting') return 'uncertain';
    return row || local(eventId) ? 'submitted' : 'unregistered';
  }

  async function status(eventId: string) {
    try {
      if (cardanoRouteConflict(db, eventId, config)) return view(eventId, 'conflict');
      const organizer = registryOrganizer(db, config, eventId);
      if (!organizer && (attempt(eventId) || local(eventId))) return view(eventId, 'conflict');
      const expected = organizer ? expectedRegistry(db, config, purchases, eventId, organizer) : null;
      const chain = await inspect(eventId, expected);
      if (chain.state === 'confirmed' && organizer) return settled(eventId, organizer, chain.onChain);
      return view(eventId, trackedState(eventId, chain));
    } catch (error) {
      return view(eventId, error instanceof ApiError && error.status === 409 ? 'conflict' : 'unavailable');
    }
  }

  async function register(eventId: string, userId: string, requestedOrganizer: string) {
    if (!policyId || !scriptAddress || !client || !evidence) {
      throw new ApiError(503, 'CARDANO_DISABLED', 'Cardano Preprod configuration or provider is unavailable');
    }
    const expected = transaction(db, () => {
      requireEventOwner(db, eventId, userId);
      const storedOrganizer = registryOrganizer(db, config, eventId);
      if ((attempt(eventId) || local(eventId)) && (!storedOrganizer || storedOrganizer !== requestedOrganizer)) {
        throw new ApiError(409, 'REGISTRY_CONFLICT', 'The stored registry organizer or route differs');
      }
      const datum = expectedRegistry(db, config, purchases, eventId, requestedOrganizer);
      const saved = attempt(eventId);
      if (saved && saved.registry_json !== JSON.stringify(datum)) {
        throw new ApiError(409, 'REGISTRY_CONFLICT', 'The frozen registry configuration differs');
      }
      return datum;
    });

    const chain = await inspect(eventId, expected);
    if (chain.state === 'conflict') throw new ApiError(409, 'REGISTRY_CONFLICT', 'Registry beacon or on-chain parameters conflict');
    if (chain.state === 'confirmed') return settled(eventId, requestedOrganizer, chain.onChain);
    if (chain.state === 'submitted' || local(eventId)) return view(eventId, trackedState(eventId, chain));
    if (!prepare) throw new ApiError(503, 'CARDANO_RELAYER_UNAVAILABLE', 'Cardano Preprod registry relayer is unavailable');

    return queue.enqueue(async () => {
      const lease = randomBytes(32).toString('hex');
      const claimed = transaction(db, () => {
        requireEventOwner(db, eventId, userId);
        if (local(eventId)) return false;
        const current = attempt(eventId);
        if (current && current.state !== 'preparing' && current.state !== 'prepared') return false;
        const time = now();
        if (current?.lease_until != null && current.lease_until > time) return false;
        if (relayerBusy(db, time, eventId)) {
          throw new ApiError(503, 'CARDANO_RELAYER_BUSY', 'A relayer transaction is still unresolved. Check its status before retrying.');
        }
        const datum = JSON.stringify(expected);
        if (JSON.stringify(expectedRegistry(db, config, purchases, eventId, requestedOrganizer)) !== datum ||
            (current && current.registry_json !== datum)) {
          throw new ApiError(409, 'REGISTRY_CONFLICT', 'The event settings changed before the registration claim');
        }
        db.prepare(`
          INSERT INTO event_cardano_registry_attempts (event_id, attempt_id, policy_id, script_address, organizer_pkh,
            registry_json, state, lease_token, lease_until, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'preparing', ?, ?, ?, ?)
          ON CONFLICT(event_id) DO UPDATE SET lease_token = excluded.lease_token, lease_until = excluded.lease_until,
            updated_at = excluded.updated_at
        `).run(eventId, randomBytes(32).toString('hex'), policyId, scriptAddress, requestedOrganizer, datum, lease, time + leaseMs, time, time);
        return true;
      });
      if (!claimed) return view(eventId, trackedState(eventId, chain));

      const current = attempt(eventId);
      if (!current) return view(eventId, 'uncertain');
      const fence = 'event_id = ? AND lease_token = ? AND lease_until > ?';
      const release = (state: State) => transaction(db, () => db.prepare(`
        UPDATE event_cardano_registry_attempts SET state = ?, lease_token = NULL, lease_until = NULL, updated_at = ?
        WHERE ${fence}
      `).run(state, now(), eventId, lease, now()));
      // The relayer queue can delay the claim. Recheck the current beacon before building or broadcasting.
      try {
        const fresh = await inspect(eventId, expected);
        if (fresh.state === 'confirmed') return settled(eventId, requestedOrganizer, fresh.onChain);
        if (fresh.state === 'conflict') {
          release('conflict');
          return view(eventId, 'conflict');
        }
        if (fresh.state !== 'unregistered') {
          release(current.state);
          return view(eventId, fresh.state);
        }
      } catch (error) {
        release(current.state);
        throw error;
      }

      if (!current.tx_hash) {
        let built;
        try {
          built = await prepare(expected);
          if (!hash.test(built.txHash) || !/^(?:[0-9a-f]{2}){1,16384}$/.test(built.signedTx)) throw new Error('Invalid preparation');
        } catch {
          release('preparing');
          throw new ApiError(503, 'CARDANO_PREPARATION_UNAVAILABLE', 'Registry preparation failed. Check the relayer and retry.');
        }
        const saved = transaction(db, () => db.prepare(`
          UPDATE event_cardano_registry_attempts SET state = 'prepared', tx_hash = ?, signed_tx = ?, updated_at = ?
          WHERE ${fence} AND tx_hash IS NULL
        `).run(built.txHash, built.signedTx, now(), eventId, lease, now()).changes === 1);
        if (!saved) return view(eventId, 'uncertain');
        try {
          const fresh = await inspect(eventId, expected);
          if (fresh.state === 'confirmed') return settled(eventId, requestedOrganizer, fresh.onChain);
          if (fresh.state !== 'unregistered') {
            release(fresh.state === 'conflict' ? 'conflict' : 'prepared');
            return view(eventId, fresh.state);
          }
        } catch (error) {
          release('prepared');
          throw error;
        }
      }

      const prepared = transaction(db, () => db.prepare(`
        UPDATE event_cardano_registry_attempts SET state = 'submitting', updated_at = ?
        WHERE ${fence} AND state = 'prepared' RETURNING tx_hash, signed_tx
      `).get(now(), eventId, lease, now()) as { tx_hash: string; signed_tx: string } | undefined);
      if (!prepared) return view(eventId, 'uncertain');

      let ack;
      try { ack = await client.submitTx(prepared.signed_tx); }
      catch { release('uncertain'); return view(eventId, 'uncertain'); }
      if (ack !== prepared.tx_hash) {
        release('uncertain');
        return view(eventId, 'uncertain');
      }
      transaction(db, () => {
        const updated = db.prepare(`UPDATE event_cardano_registry_attempts SET state = 'submitted', lease_token = NULL,
          lease_until = NULL, updated_at = ? WHERE ${fence}`).run(now(), eventId, lease, now());
        if (updated.changes) saveLocal.run(eventId, policyId, scriptAddress, requestedOrganizer, prepared.tx_hash, now());
      });
      return view(eventId, trackedState(eventId, chain));
    });
  }

  return { status, register, available: !!(client && evidence && prepare && policyId && scriptAddress) };
}
