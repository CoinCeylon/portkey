// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { deserializeAddress, type UTxO } from '@meshsdk/core';
import type { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { blake2b } from '@noble/hashes/blake2.js';
import type { createAuth } from '../auth.ts';
import { parseCardanoPaymentAddress } from '../cardano-address.ts';
import { registrationRow } from '../event-registration.ts';
import { requireEventOwner, uuid } from '../events.ts';
import { ApiError, jsonRequired, parse } from '../http.ts';
import { withCardanoDeadline } from '../ticket-ownership.ts';
import { insertRoutePin, routePinStatus, usesFixtureRoute } from '../purchase-route.ts';
import type { createStaff } from '../staff.ts';
import {
  buildExplorerTxUrl,
  derivePortkeyScript,
  loadCardanoConfig,
  toPublicCardanoConfig,
  type CardanoConfig,
} from './config.ts';
import { readCardanoTransaction } from './confirmation.ts';
import { createLegacyGateHistory } from './gate.ts';
import {
  findEventRegistryUtxo,
  findTicketRefByAssetId,
  getEventResaleListings,
  getWalletTickets,
  type CardanoChainClient,
} from './queries.ts';
import {
  createPreprodBlockfrostProvider,
  createRelayerWallet,
  createSerialQueue,
  type BlockfrostLikeProvider,
  type RelayerWalletHandle,
  type SerialTaskQueue,
} from './relayer.ts';
import { inspectStudentResaleTx, mintEventRegistryOnPreprod } from './tx-builders.ts';
import { deriveRegistryBeaconName } from '../../../../packages/sdk/cardano/datum.ts';
import type { EventRegistryData } from '../../../../packages/shared-types/cardano.ts';

const blake2b256 = (data: Uint8Array) => blake2b(data, { dkLen: 32 });

const registerCardanoInput = z.strictObject({
  organizerAddressHex: z.string().regex(/^(?:[0-9a-f]{58}|[0-9a-f]{114})$/i).optional(),
  organizerPkh: z.string().length(56).regex(/^[0-9a-f]+$/i).optional(),
});

const cosignResaleInput = z.strictObject({
  assetId: z.string().length(56).regex(/^[0-9a-f]+$/i),
  buyerPkh: z.string().length(56).regex(/^[0-9a-f]+$/i),
  txHex: z.string().min(64).regex(/^[0-9a-f]+$/i),
  submit: z.boolean().optional(),
});

const submitTxInput = z.strictObject({
  txHex: z.string().min(64).regex(/^[0-9a-f]+$/i),
});

const walletQuery = z.strictObject({
  walletAddress: z.string().min(10).startsWith('addr_test1'),
});

const resalesQuery = z.strictObject({
  eventId: z.string().uuid().optional(),
});

const gateScansQuery = z.strictObject({
  eventId: z.string().uuid(),
});

const txHashParam = z.string().length(64).regex(/^[0-9a-f]+$/i);

export interface CardanoServiceOptions {
  config: CardanoConfig;
  provider?: BlockfrostLikeProvider | null;
  client?: CardanoChainClient | null;
  relayer?: RelayerWalletHandle | null;
  queue?: SerialTaskQueue;
  mintRegistry?: (registry: EventRegistryData) => Promise<{ txHash: string; beaconUnit: string }>;
}

export async function prepareCardanoService(
  env: NodeJS.ProcessEnv,
  log: (event: string) => void,
): Promise<CardanoServiceOptions> {
  let config = loadCardanoConfig(env);
  let provider: BlockfrostLikeProvider | null = null;
  let client: CardanoChainClient | null = null;
  let relayer: RelayerWalletHandle | null = null;

  if (config.blockfrostProjectId || config.blockfrostUrl) {
    try {
      const bf = createPreprodBlockfrostProvider({
        projectId: config.blockfrostProjectId,
        url: config.blockfrostUrl,
      });
      provider = bf;
      let preprod: Promise<void> | undefined;
      function assertPreprod() {
        preprod ??= withCardanoDeadline(async () => {
          const genesis: unknown = await bf.get('genesis');
          if (!genesis || typeof genesis !== 'object' || !('network_magic' in genesis) || genesis.network_magic !== 1) {
            throw new Error('Cardano provider must serve Preprod');
          }
        }).catch((error) => {
          preprod = undefined;
          throw error;
        });
        return preprod;
      }
      client = {
        assertPreprod,
        async fetchScriptUtxos(addr) { await assertPreprod(); return bf.fetchAddressUTxOs(addr); },
        async fetchAddressUtxos(addr) { await assertPreprod(); return bf.fetchAddressUTxOs(addr); },
        async fetchTxInfo(hash) { await assertPreprod(); return readCardanoTransaction(bf, hash); },
        async submitTx(txHex) { await assertPreprod(); return bf.submitTx(txHex); },
      };
    } catch {
      log('cardano_provider_unavailable');
    }
  }

  if (config.relayerMnemonicWords) {
    try {
      relayer = await createRelayerWallet(config.relayerMnemonicWords, provider ?? undefined);
      if (config.relayerPkh && config.relayerPkh !== relayer.pkh) {
        log('cardano_relayer_pkh_override_mismatch');
      }
      const derived = derivePortkeyScript(relayer.pkh, config.destinationGenesisHash);
      config = {
        ...config,
        relayerPkh: relayer.pkh,
        scriptCbor: derived.scriptCbor,
        policyId: derived.policyId,
        scriptAddress: derived.scriptAddress,
      };
    } catch {
      log('cardano_relayer_unavailable');
    }
  }

  return {
    config,
    provider,
    client,
    relayer,
    queue: createSerialQueue(),
  };
}

export function mountCardanoRoutes(
  api: Router,
  db: DatabaseSync,
  auth: ReturnType<typeof createAuth>,
  staff: ReturnType<typeof createStaff>,
  options: CardanoServiceOptions | undefined,
  env: NodeJS.ProcessEnv,
  now: () => number,
) {
  const cfg = options?.config ?? loadCardanoConfig(env);
  const queue = options?.queue ?? createSerialQueue();
  const client = options?.client ?? null;
  const provider = options?.provider ?? null;
  const relayer = options?.relayer ?? null;

  const listLegacyGateHistory = createLegacyGateHistory(db, staff, cfg.explorerBaseUrl);

  function requireScriptConfig() {
    if (!cfg.policyId || !cfg.scriptAddress || !cfg.scriptCbor || !cfg.relayerPkh) {
      throw new ApiError(503, 'CARDANO_DISABLED', 'Cardano Preprod relayer or script parameters are not configured');
    }
    return {
      policyId: cfg.policyId,
      scriptAddress: cfg.scriptAddress,
      scriptCbor: cfg.scriptCbor,
      relayerPkh: cfg.relayerPkh,
    };
  }

  api.get('/cardano/config', (_req, res) => {
    res.json(toPublicCardanoConfig(cfg));
  });

  api.get('/cardano/events/:eventId/registry', async (req, res) => {
    const eventId = parse(uuid, req.params.eventId);
    const localRow = db
      .prepare('SELECT event_id, policy_id, script_address, organizer_pkh, tx_hash, created_at FROM event_cardano_registries WHERE event_id = ?')
      .get(eventId) as
      | { event_id: string; policy_id: string; script_address: string; organizer_pkh: string; tx_hash: string; created_at: number }
      | undefined;

    const local = localRow ? {
      policyId: localRow.policy_id,
      scriptAddress: localRow.script_address,
      organizerPkh: localRow.organizer_pkh,
      txHash: localRow.tx_hash,
      explorerUrl: buildExplorerTxUrl(cfg.explorerBaseUrl, localRow.tx_hash),
      createdAt: localRow.created_at,
    } : null;
    const unavailable = { eventId, state: 'unavailable', registered: false, local, onChain: null };
    const { policyId, scriptAddress } = cfg;
    if (!client || !policyId || !scriptAddress) return res.json(unavailable);

    try {
      const found = await withCardanoDeadline(() => findEventRegistryUtxo(client, policyId, scriptAddress, eventId));
      if (!found) {
        return res.json({ eventId, state: local ? 'submitted' : 'unregistered', registered: false, local, onChain: null });
      }
      const txHash = found.utxo.input.txHash;
      const observation = await withCardanoDeadline(() => client.fetchTxInfo(txHash));
      if (observation.state === 'awaiting_confirmation') {
        return res.json({ eventId, state: 'submitted', registered: false, local, onChain: null });
      }
      const lovelace = found.utxo.output.amount.find((asset) => asset.unit === 'lovelace')?.quantity;
      if (observation.state !== 'confirmed' || !lovelace || !/^[1-9][0-9]*$/.test(lovelace)) return res.json(unavailable);
      return res.json({
        eventId, state: 'confirmed', registered: true, local,
        onChain: { txHash, outputIndex: found.utxo.input.outputIndex, lovelace, beaconUnit: found.beaconUnit, datum: found.datum },
      });
    } catch {
      return res.json(unavailable);
    }
  });

  async function handleRegisterEvent(req: Parameters<Router['post']>[1] extends (req: infer R, ...args: never[]) => unknown ? R : never, res: any) {
    const identity = auth.requireIdentity(req, true);
    const eventId = parse(uuid, req.params.eventId);
    const body = parse(registerCardanoInput, req.body);
    const { policyId, scriptAddress, scriptCbor } = requireScriptConfig();
    requireEventOwner(db, eventId, identity.id);

    const existing = db
      .prepare('SELECT event_id, policy_id, script_address, organizer_pkh, tx_hash, created_at FROM event_cardano_registries WHERE event_id = ?')
      .get(eventId) as
      | { event_id: string; policy_id: string; script_address: string; organizer_pkh: string; tx_hash: string; created_at: number }
      | undefined;

    if (existing) {
      return res.status(200).json({
        eventId,
        registered: false,
        state: 'submitted',
        txHash: existing.tx_hash,
        policyId: existing.policy_id,
        scriptAddress: existing.script_address,
        organizerPkh: existing.organizer_pkh,
        explorerUrl: buildExplorerTxUrl(cfg.explorerBaseUrl, existing.tx_hash),
      });
    }

    let organizerPkh = body.organizerPkh?.toLowerCase() ?? null;
    if (body.organizerAddressHex) {
      const parsedAddr = parseCardanoPaymentAddress(body.organizerAddressHex.toLowerCase());
      if (!parsedAddr) {
        throw new ApiError(400, 'INVALID_CARDANO_ADDRESS', 'Connect a Cardano Preprod wallet address first');
      }
      if (organizerPkh && organizerPkh !== parsedAddr.paymentKeyHash) {
        throw new ApiError(400, 'PKH_MISMATCH', 'Organizer PKH does not match connected address');
      }
      organizerPkh = parsedAddr.paymentKeyHash;
    }
    if (!organizerPkh) {
      if (!relayer) {
        throw new ApiError(400, 'ORGANIZER_WALLET_REQUIRED', 'Provide organizerAddressHex or organizerPkh to register on Cardano');
      }
      organizerPkh = relayer.pkh;
    }

    const eventRow = db.prepare('SELECT resale_cap_bps, royalty_bps FROM events WHERE id = ?').get(eventId) as
      | { resale_cap_bps: number; royalty_bps: number }
      | undefined;
    if (!eventRow) throw new ApiError(404, 'EVENT_NOT_FOUND', 'Event not found');

    const tierRows = db
      .prepare('SELECT id, price_lovelace, supply, student_only FROM ticket_tiers WHERE event_id = ? ORDER BY position')
      .all(eventId) as Array<{ id: string; price_lovelace: number; supply: number; student_only: number }>;

    const midnightRow = registrationRow(db, eventId);
    const sourceGenesisHash = (midnightRow?.source_genesis_hash ?? env.PORTKEY_RELAY_SOURCE_GENESIS_HASH ?? '00'.repeat(32)).toLowerCase();
    const sourceContractAddress = (midnightRow?.source_contract_address ?? env.PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS ?? '00'.repeat(32)).toLowerCase();
    const relayVerificationKey = (env.PORTKEY_PURCHASE_VERIFICATION_KEY ?? '00'.repeat(32)).toLowerCase();

    const registryDatum: EventRegistryData = {
      eventId,
      sourceGenesisHash,
      sourceContractAddress,
      relayVerificationKey,
      organizerPkh,
      maxResaleBps: eventRow.resale_cap_bps,
      royaltyBps: eventRow.royalty_bps,
      tiers: tierRows.map((t) => ({
        tierId: t.id,
        priceLovelace: t.price_lovelace,
        supply: t.supply,
        sold: 0,
        studentOnly: t.student_only === 1,
      })),
      consumedPermits: [],
    };

    const routePin = {
      sourceGenesisHash,
      sourceContractAddress,
      destinationGenesisHash: cfg.destinationGenesisHash,
      destinationPolicyId: policyId,
      verificationKey: relayVerificationKey,
    };
    if (midnightRow && !usesFixtureRoute(routePin)) {
      const pinState = routePinStatus(db, eventId, routePin);
      if (pinState === 'conflict') {
        throw new ApiError(409, 'ROUTE_CONFLICT', 'Purchase relay route is already pinned to different parameters');
      }
      if (pinState === 'missing') {
        insertRoutePin(db, eventId, routePin);
      }
    }

    const submitMintRegistry =
      options?.mintRegistry ??
      (provider && relayer
        ? (reg: EventRegistryData) =>
            mintEventRegistryOnPreprod({
              provider,
              relayer,
              scriptCbor,
              policyId,
              scriptAddress,
              registry: reg,
            })
        : null);

    if (!submitMintRegistry) {
      throw new ApiError(503, 'CARDANO_RELAYER_UNAVAILABLE', 'Cardano Preprod provider or relayer mnemonic is not configured');
    }

    try {
      await client?.assertPreprod?.();
    } catch {
      throw new ApiError(503, 'CARDANO_PROVIDER_UNAVAILABLE', 'Cardano Preprod provider verification is unavailable');
    }
    const minted = await queue.enqueue(() => submitMintRegistry(registryDatum));
    db.prepare(`
      INSERT INTO event_cardano_registries (event_id, policy_id, script_address, organizer_pkh, tx_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(eventId, policyId, scriptAddress, organizerPkh, minted.txHash, now());

    return res.status(202).json({
      eventId,
      registered: false,
      state: 'submitted',
      txHash: minted.txHash,
      beaconUnit: minted.beaconUnit ?? policyId + deriveRegistryBeaconName(blake2b256, eventId),
      policyId,
      scriptAddress,
      organizerPkh,
      explorerUrl: buildExplorerTxUrl(cfg.explorerBaseUrl, minted.txHash),
    });
  }

  api.post('/cardano/events/:eventId/registry', jsonRequired, handleRegisterEvent);
  api.post('/events/:eventId/cardano-registry', jsonRequired, handleRegisterEvent);

  api.get('/cardano/tickets', async (req, res) => {
    const { walletAddress } = parse(walletQuery, req.query);
    if (!cfg.policyId || !cfg.scriptAddress || !client) {
      return res.json({ tickets: [] });
    }
    try {
      deserializeAddress(walletAddress);
    } catch {
      throw new ApiError(400, 'INVALID_WALLET_ADDRESS', 'Expected a valid Cardano Preprod bech32 address');
    }
    const tickets = await getWalletTickets(client, cfg.policyId, cfg.scriptAddress, walletAddress);
    return res.json({ tickets });
  });

  api.get('/cardano/resales', async (req, res) => {
    const { eventId } = parse(resalesQuery, req.query);
    if (!cfg.policyId || !cfg.scriptAddress || !client) {
      return res.json({ listings: [] });
    }
    const listings = await getEventResaleListings(client, cfg.policyId, cfg.scriptAddress, eventId);
    return res.json({ listings });
  });

  api.post('/cardano/resale/cosign', jsonRequired, async (req, res) => {
    const identity = auth.requireIdentity(req, true);
    const { assetId, buyerPkh, txHex, submit } = parse(cosignResaleInput, req.body);
    const { policyId, scriptAddress, relayerPkh } = requireScriptConfig();
    if (!client || !relayer) {
      throw new ApiError(503, 'CARDANO_RELAYER_UNAVAILABLE', 'Cardano Preprod relayer is unavailable');
    }

    const credRow = db
      .prepare(`
        SELECT i.state FROM student_credentials c
        JOIN student_credential_issuances i ON i.credential_id = c.id
        WHERE c.account_id = ?
      `)
      .get(identity.id) as { state: string } | undefined;

    if (!credRow || credRow.state !== 'confirmed') {
      throw new ApiError(403, 'STUDENT_CREDENTIAL_REQUIRED', 'Verify your student eligibility before buying a student-only resale ticket');
    }

    const target = await findTicketRefByAssetId(client, policyId, scriptAddress, assetId);
    if (!target || target.ticket.extra.status !== 'listed' || !target.holdsUserToken) {
      throw new ApiError(404, 'RESALE_LISTING_NOT_FOUND', 'Resale listing UTxO is no longer available on Preprod');
    }
    if (!target.ticket.extra.studentOnly) {
      throw new ApiError(400, 'NOT_STUDENT_ONLY_TICKET', 'General tickets do not require relayer co-signing on resale');
    }

    const relayerUtxos: UTxO[] = await relayer.getUtxos();
    const check = inspectStudentResaleTx({
      txHex,
      targetUtxo: target.utxo,
      relayerUtxos,
      requiredSignerPkh: relayerPkh,
    });
    if (!check.ok) {
      throw new ApiError(400, 'INVALID_RESALE_TX', check.reason ?? 'Resale transaction failed validation');
    }

    const signedTxHex = await relayer.signTx(txHex, true);
    let txHash: string | null = null;
    if (submit !== false && provider) {
      txHash = await provider.submitTx(signedTxHex);
    }
    return res.json({
      signedTxHex,
      buyerPkh: buyerPkh.toLowerCase(),
      txHash,
      ...(txHash ? { explorerUrl: buildExplorerTxUrl(cfg.explorerBaseUrl, txHash) } : {}),
    });
  });

  api.get('/cardano/tx/:txHash', async (req, res) => {
    const hash = parse(txHashParam, req.params.txHash).toLowerCase();
    const explorerUrl = buildExplorerTxUrl(cfg.explorerBaseUrl, hash);
    if (!client) throw new ApiError(503, 'CARDANO_PROVIDER_UNAVAILABLE', 'Cardano Preprod confirmation is unavailable');
    try {
      const info = await withCardanoDeadline(() => client.fetchTxInfo(hash));
      return res.json({ ...info, txHash: hash, confirmed: info.state === 'confirmed', explorerUrl });
    } catch {
      throw new ApiError(503, 'CARDANO_CONFIRMATION_UNAVAILABLE', 'Cardano Preprod confirmation is unavailable');
    }
  });

  api.post('/cardano/submit', jsonRequired, async (req, res) => {
    auth.requireIdentity(req, true);
    const { txHex } = parse(submitTxInput, req.body);
    if (!client) {
      throw new ApiError(503, 'CARDANO_PROVIDER_UNAVAILABLE', 'Cardano Preprod submission provider is not configured');
    }
    const txHash = await client.submitTx(txHex);
    return res.status(202).json({
      txHash,
      explorerUrl: buildExplorerTxUrl(cfg.explorerBaseUrl, txHash),
    });
  });

  api.post('/gate/scan', (req, _res) => {
    auth.requireIdentity(req, true);
    throw new ApiError(410, 'GATE_LEGACY_DISABLED', 'Legacy gate admission is disabled. Use the event-scoped check-in integration.');
  });

  api.get('/gate/scans', (req, res) => {
    const identity = auth.requireIdentity(req);
    const { eventId } = parse(gateScansQuery, req.query);
    res.json({ scans: listLegacyGateHistory(identity.id, eventId.toLowerCase()) });
  });
}
