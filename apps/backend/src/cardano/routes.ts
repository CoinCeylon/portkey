// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { deserializeAddress } from '@meshsdk/core';
import type { Request, Response, Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { createAuth } from '../auth.ts';
import { createRegistrationWorker } from '../registration-worker.ts';
import { requireEventOwner, uuid } from '../events.ts';
import type { PurchaseApiOptions } from '../purchases.ts';
import { ApiError, jsonRequired, parse } from '../http.ts';
import { withCardanoDeadline } from '../ticket-ownership.ts';
import type { createStaff } from '../staff.ts';
import {
  buildExplorerTxUrl,
  loadCardanoConfig,
  requireMatchingRelayer,
  toPublicCardanoConfig,
  type CardanoConfig,
} from './config.ts';
import { readCardanoTransaction } from './confirmation.ts';
import { createLegacyGateHistory } from './gate.ts';
import {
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
import { createBlockfrostEvidence, type CardanoEvidenceReader, type CardanoRedemptionEvidenceReader } from './blockfrost-evidence.ts';
import { createCardanoRegistry, type PreparedRegistry } from './registry.ts';
import { prepareEventRegistryOnPreprod } from './tx-builders.ts';
import type { EventRegistryData } from '../../../../packages/shared-types/cardano.ts';


const organizerWallet = z.strictObject({ addressHex: z.string().regex(/^(?:[0-9a-f]{58}|[0-9a-f]{114})$/) });
const registrationProof = z.strictObject({
  challengeId: z.string().regex(/^[0-9a-f]{64}$/),
  signature: z.string().max(10_240).regex(/^(?:[0-9a-f]{2})+$/i),
  key: z.string().max(1_024).regex(/^(?:[0-9a-f]{2})+$/i),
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
  evidence?: CardanoEvidenceReader;
  prepareRegistry?: (registry: EventRegistryData) => Promise<PreparedRegistry>;
}

export type PreparedCardanoService = CardanoServiceOptions & { evidence?: CardanoRedemptionEvidenceReader };

// Startup is the only chance to enable the provider for this process. Give a
// cold connection one more attempt, without retrying invalid genesis data.
export async function checkPreprodAtStartup(evidence: Pick<CardanoEvidenceReader, 'assertPreprod'>) {
  const check = (signal: AbortSignal) => evidence.assertPreprod(signal);
  try {
    await withCardanoDeadline(check, 3_000);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 503) &&
        !(error instanceof TypeError && error.cause)) throw error;
    await withCardanoDeadline(check, 8_000);
  }
}

export async function prepareCardanoService(
  env: NodeJS.ProcessEnv,
  log: (event: string) => void,
): Promise<PreparedCardanoService> {
  let config: CardanoConfig;
  try {
    config = loadCardanoConfig(env);
  } catch {
    log('cardano_route_configuration_invalid');
    return { config: loadCardanoConfig({}) };
  }
  const hasProviderConfig = Boolean(config.demeterApiKey || config.blockfrostProjectId || config.blockfrostUrl);
  if (!hasProviderConfig || !config.relayerMnemonicWords) return { config };

  try {
    const providerSource = {
      projectId: config.blockfrostProjectId,
      url: config.blockfrostUrl,
      demeterApiKey: config.demeterApiKey ?? null,
    };
    const provider = createPreprodBlockfrostProvider(providerSource);
    const relayer = await createRelayerWallet(config.relayerMnemonicWords, provider);
    requireMatchingRelayer(config.relayerPkh, relayer.pkh);
    const evidence = createBlockfrostEvidence(providerSource);
    await checkPreprodAtStartup(evidence);
    const client: CardanoChainClient = {
      fetchScriptUtxos: (address) => provider.fetchAddressUTxOs(address),
      fetchAddressUtxos: (address) => provider.fetchAddressUTxOs(address),
      fetchTxInfo: (hash) => readCardanoTransaction(provider, hash),
      submitTx: (txHex) => provider.submitTx(txHex),
    };
    return { config, provider, client, evidence, relayer, queue: createSerialQueue() };
  } catch {
    log('cardano_provider_or_relayer_unavailable');
    return { config };
  }
}

export function mountCardanoRoutes(
  api: Router,
  db: DatabaseSync,
  auth: ReturnType<typeof createAuth>,
  staff: ReturnType<typeof createStaff>,
  options: CardanoServiceOptions | undefined,
  purchases: PurchaseApiOptions,
  now: () => number,
) {
  const cfg = options?.config ?? loadCardanoConfig({});
  const queue = options?.queue ?? createSerialQueue();
  const client = options?.client ?? null;
  const provider = options?.provider ?? null;
  const relayer = options?.relayer ?? null;

  const listLegacyGateHistory = createLegacyGateHistory(db, staff, cfg.explorerBaseUrl);

  const { policyId, scriptAddress, scriptCbor } = cfg;
  const prepare = options?.prepareRegistry ?? (provider && relayer && policyId && scriptAddress && scriptCbor
    ? (registry: EventRegistryData) => prepareEventRegistryOnPreprod({ provider, relayer, policyId, scriptAddress, scriptCbor, registry })
    : undefined);
  const registry = createCardanoRegistry(db, cfg, purchases, options?.evidence, client, queue, prepare, now);

  api.get('/cardano/config', (_req, res) => res.json(toPublicCardanoConfig(cfg, !!client)));
  api.get('/cardano/events/:eventId/registry', async (req, res) =>
    res.json(await registry.status(parse(uuid, req.params.eventId))));

  const jobs = createRegistrationWorker(db, cfg, purchases, registry, now);
  const path = '/events/:eventId/registration';
  api.get(path, (req, res) => {
    res.json(jobs.status(parse(uuid, req.params.eventId), auth.requireIdentity(req).id));
  });
  function owner(req: Request) {
    const identity = auth.requireIdentity(req, true);
    const id = parse(uuid, req.params.eventId);
    requireEventOwner(db, id, identity.id);
    auth.limitRequests('event-registration', identity, req.socket.remoteAddress ?? 'unknown', 40, 240);
    return { id, identity };
  }
  api.post(path + '/challenge', jsonRequired, (req, res) => {
    const { id, identity } = owner(req);
    res.json(jobs.challenge(id, identity, parse(organizerWallet, req.body).addressHex));
  });
  api.post(path + '/retry', jsonRequired, (req, res) => {
    const { id, identity } = owner(req);
    parse(z.strictObject({}), req.body);
    res.status(202).json(jobs.retry(id, identity.id));
  });
  function handleRegisterEvent(req: Request, res: Response) {
    const { id, identity } = owner(req);
    const job = jobs.request(id, identity, parse(registrationProof, req.body));
    res.status(job.phase === 'confirmed' ? 200 : 202).json(job);
  }
  // Both older write aliases require the same proof. Only the worker can call register().
  api.post([path, '/cardano/events/:eventId/registry', '/events/:eventId/cardano-registry'], jsonRequired, handleRegisterEvent);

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

  api.post('/cardano/resale/cosign', (req, _res) => {
    auth.requireIdentity(req, true);
    throw new ApiError(503, 'STUDENT_RESALE_DISABLED', 'Student resale co-signing is temporarily unavailable');
  });

  api.get('/cardano/tx/:txHash', async (req, res) => {
    const hash = parse(txHashParam, req.params.txHash).toLowerCase();
    const explorerUrl = buildExplorerTxUrl(cfg.explorerBaseUrl, hash);
    if (!client) throw new ApiError(503, 'CARDANO_PROVIDER_UNAVAILABLE', 'Cardano Preprod confirmation is unavailable');
    try {
      const info = await withCardanoDeadline(() => client.fetchTxInfo(hash), 4_000);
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
  return jobs;
}
