// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { applyParamsToScript, resolveScriptHash, serializePlutusScript } from '@meshsdk/core';
import { ed25519 } from '@noble/curves/ed25519.js';
import { z } from 'zod';
import { PORTKEY_TICKET_COMPILED_CODE } from '../../../../packages/sdk/cardano/blueprint.ts';
import type { CardanoPublicConfig } from '../../../../packages/shared-types/cardano.ts';
import { usesFixtureBuyer, usesFixtureRoute, type PurchaseRoutePin } from '../purchase-route.ts';

export const CARDANO_PREPROD_GENESIS_HASH = '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86';
export const CARDANO_PREPROD_NETWORK_MAGIC = 1;
export const BLOCKFROST_PREPROD_URL = 'https://cardano-preprod.blockfrost.io/api/v0';
export const DEFAULT_CARDANO_EXPLORER_BASE_URL = 'https://preprod.cexplorer.io';
export const DEFAULT_REFERENCE_LKR_PER_ADA = 200;

const hex32 = z.string().length(64).regex(/^[0-9a-f]+$/i);
const hex28 = z.string().length(56).regex(/^[0-9a-f]+$/i);

const envSchema = z.object({
  BLOCKFROST_PROJECT_ID: z.string().trim().min(1).optional(),
  BLOCKFROST_URL: z.string().trim().url().optional(),
  CARDANO_RELAYER_MNEMONIC: z.string().trim().min(1).optional(),
  CARDANO_RELAYER_PKH: hex28.optional(),
  CARDANO_SCRIPT_ADDRESS: z.string().min(1).optional(),
  PORTKEY_RELAY_DESTINATION_GENESIS_HASH: hex32.optional(),
  PORTKEY_RELAY_DESTINATION_POLICY_ID: hex28.optional(),
  PORTKEY_PURCHASE_VERIFICATION_KEY: hex32.optional(),
  CARDANO_PREPROD_GENESIS_HASH: hex32.optional(),
  CARDANO_EXPLORER_BASE_URL: z.string().trim().url().optional(),
  CARDANO_REFERENCE_LKR_PER_ADA: z.string().regex(/^[1-9][0-9]*$/).transform(Number).optional(),
});

export interface CardanoConfig {
  blockfrostProjectId: string | null;
  blockfrostUrl: string | null;
  relayerMnemonicWords: string[] | null;
  relayerPkh: string | null;
  destinationGenesisHash: string;
  explorerBaseUrl: string;
  referenceRateLkrPerAda: number;
  scriptCbor: string | null;
  policyId: string | null;
  scriptAddress: string | null;
  relayVerificationKey?: string;
}

export function validRelayKey(key: string) {
  try {
    const point = ed25519.Point.fromHex(key);
    return /^[0-9a-f]{64}$/.test(key) && !point.is0() && point.isTorsionFree();
  } catch {
    return false;
  }
}

export function requireApprovedPreprodProvider(projectId: string | null, url: string | null) {
  if (!projectId || !/^preprod[A-Za-z0-9]{32}$/.test(projectId) ||
      (url && url.replace(/\/$/, '') !== BLOCKFROST_PREPROD_URL)) {
    throw new Error('Use an approved Blockfrost Preprod project and endpoint. Mainnet and Preview are unsupported.');
  }
}

export function requirePreprodNetwork(genesis: unknown) {
  if (!genesis || typeof genesis !== 'object' || !('network_magic' in genesis) ||
      genesis.network_magic !== CARDANO_PREPROD_NETWORK_MAGIC) {
    throw new Error('Cardano provider does not report Preprod network magic');
  }
}

export function requireMatchingRelayer(expected: string | null, derived: string) {
  if (expected !== derived) throw new Error('Configured Cardano relayer payment key hash does not match its mnemonic');
}

export function requireLivePurchaseRoute(config: CardanoConfig, pin: PurchaseRoutePin) {
  requireApprovedPreprodProvider(config.blockfrostProjectId, config.blockfrostUrl);
  if (config.destinationGenesisHash !== CARDANO_PREPROD_GENESIS_HASH ||
      pin.destinationGenesisHash !== config.destinationGenesisHash || !config.policyId || !config.scriptAddress ||
      pin.destinationPolicyId !== config.policyId || pin.verificationKey !== config.relayVerificationKey ||
      !validRelayKey(pin.verificationKey) || usesFixtureRoute(pin) ||
      /^0+$/.test(pin.sourceGenesisHash) || /^0+$/.test(pin.sourceContractAddress)) {
    throw new Error('Purchase relay route is inconsistent with the canonical Cardano Preprod configuration');
  }
}

export function derivePortkeyScript(relayerPkh: string, destinationGenesisHash: string): {
  scriptCbor: string;
  policyId: string;
  scriptAddress: string;
} {
  const normalizedPkh = relayerPkh.toLowerCase();
  const normalizedGenesis = destinationGenesisHash.toLowerCase();
  if (!/^[0-9a-f]{56}$/.test(normalizedPkh)) {
    throw new Error('Invalid or missing environment settings: relayerPkh must be 56 hex chars');
  }
  if (!/^[0-9a-f]{64}$/.test(normalizedGenesis)) {
    throw new Error('Invalid or missing environment settings: destinationGenesisHash must be 64 hex chars');
  }
  const scriptCbor = applyParamsToScript(
    PORTKEY_TICKET_COMPILED_CODE,
    [{ bytes: normalizedPkh }, { bytes: normalizedGenesis }],
    'JSON',
  );
  const policyId = resolveScriptHash(scriptCbor, 'V3').toLowerCase();
  const { address: scriptAddress } = serializePlutusScript(
    { code: scriptCbor, version: 'V3' },
    undefined,
    0,
  );
  return { scriptCbor, policyId, scriptAddress };
}

export function loadCardanoConfig(input: NodeJS.ProcessEnv): CardanoConfig {
  const parsed = envSchema.safeParse(input);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid or missing environment settings: ${fields.join(', ')}`);
  }
  const env = parsed.data;

  if (env.BLOCKFROST_PROJECT_ID || env.BLOCKFROST_URL) {
    requireApprovedPreprodProvider(env.BLOCKFROST_PROJECT_ID ?? null, env.BLOCKFROST_URL ?? null);
  }

  let relayerMnemonicWords: string[] | null = null;
  if (env.CARDANO_RELAYER_MNEMONIC) {
    const words = env.CARDANO_RELAYER_MNEMONIC.trim().split(/\s+/);
    if (words.length < 12) {
      throw new Error('Invalid or missing environment settings: CARDANO_RELAYER_MNEMONIC');
    }
    relayerMnemonicWords = words;
  }

  const destinationGenesisHash = (
    env.PORTKEY_RELAY_DESTINATION_GENESIS_HASH ??
    env.CARDANO_PREPROD_GENESIS_HASH ??
    CARDANO_PREPROD_GENESIS_HASH
  ).toLowerCase();
  if ([env.PORTKEY_RELAY_DESTINATION_GENESIS_HASH, env.CARDANO_PREPROD_GENESIS_HASH]
    .some((value) => value && value.toLowerCase() !== CARDANO_PREPROD_GENESIS_HASH)) {
    throw new Error('Expected the canonical Cardano Preprod Shelley genesis hash');
  }

  const explorerBaseUrl = (env.CARDANO_EXPLORER_BASE_URL ?? DEFAULT_CARDANO_EXPLORER_BASE_URL).replace(/\/+$/, '');
  const relayerPkh = env.CARDANO_RELAYER_PKH?.toLowerCase() ?? null;
  if ((relayerMnemonicWords && !relayerPkh) || (relayerPkh && (/^0+$/.test(relayerPkh) || usesFixtureBuyer(relayerPkh)))) {
    throw new Error('Expected a configured Cardano relayer payment key hash');
  }
  const derived = relayerPkh ? derivePortkeyScript(relayerPkh, destinationGenesisHash) : null;
  const relayVerificationKey = env.PORTKEY_PURCHASE_VERIFICATION_KEY;
  if ((derived && (!env.PORTKEY_RELAY_DESTINATION_POLICY_ID || !env.CARDANO_SCRIPT_ADDRESS)) ||
      (env.PORTKEY_RELAY_DESTINATION_POLICY_ID && env.PORTKEY_RELAY_DESTINATION_POLICY_ID !== derived?.policyId) ||
      (env.CARDANO_SCRIPT_ADDRESS && env.CARDANO_SCRIPT_ADDRESS !== derived?.scriptAddress)) {
    throw new Error('Configured Cardano policy or script address does not match the derived Preprod route');
  }
  if (relayVerificationKey && (!validRelayKey(relayVerificationKey) ||
      usesFixtureRoute({ destinationGenesisHash, destinationPolicyId: derived?.policyId ?? '',
        verificationKey: relayVerificationKey, sourceGenesisHash: '', sourceContractAddress: '' }))) {
    throw new Error('Expected a valid non-fixture purchase relay verification key');
  }

  return {
    blockfrostProjectId: env.BLOCKFROST_PROJECT_ID ?? null,
    blockfrostUrl: env.BLOCKFROST_URL ?? null,
    relayerMnemonicWords,
    relayerPkh,
    destinationGenesisHash,
    explorerBaseUrl,
    referenceRateLkrPerAda: env.CARDANO_REFERENCE_LKR_PER_ADA ?? DEFAULT_REFERENCE_LKR_PER_ADA,
    scriptCbor: derived?.scriptCbor ?? null,
    policyId: derived?.policyId ?? null,
    scriptAddress: derived?.scriptAddress ?? null,
    relayVerificationKey,
  };
}

export function toPublicCardanoConfig(config: CardanoConfig, available: boolean): CardanoPublicConfig {
  return {
    enabled: available && Boolean(config.policyId && config.scriptAddress && config.relayerPkh),
    network: 'preprod',
    networkId: 0,
    policyId: config.policyId,
    scriptAddress: config.scriptAddress,
    relayerPkh: config.relayerPkh,
    destinationGenesisHash: config.destinationGenesisHash,
    explorerBaseUrl: config.explorerBaseUrl,
    referenceRateLkrPerAda: config.referenceRateLkrPerAda,
  };
}

export function buildExplorerTxUrl(explorerBaseUrl: string, txHash: string): string {
  return `${explorerBaseUrl.replace(/\/+$/, '')}/tx/${txHash}`;
}
