// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { applyParamsToScript, resolveScriptHash, serializePlutusScript } from '@meshsdk/core';
import { z } from 'zod';
import { PORTKEY_TICKET_COMPILED_CODE } from '../../../../packages/sdk/cardano/blueprint.ts';
import type { CardanoPublicConfig } from '../../../../packages/shared-types/cardano.ts';

export const CARDANO_PREPROD_GENESIS_HASH = 'd4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937';
export const DEFAULT_CARDANO_EXPLORER_BASE_URL = 'https://preprod.cexplorer.io';
export const DEFAULT_REFERENCE_LKR_PER_ADA = 200;

const hex32 = z.string().length(64).regex(/^[0-9a-f]+$/i);
const hex28 = z.string().length(56).regex(/^[0-9a-f]+$/i);

const envSchema = z.object({
  BLOCKFROST_PROJECT_ID: z.string().trim().min(1).optional(),
  BLOCKFROST_URL: z.string().trim().url().optional(),
  CARDANO_RELAYER_MNEMONIC: z.string().trim().min(1).optional(),
  CARDANO_RELAYER_PKH: hex28.optional(),
  PORTKEY_RELAY_DESTINATION_GENESIS_HASH: hex32.optional(),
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

  if (env.BLOCKFROST_PROJECT_ID && env.BLOCKFROST_PROJECT_ID.startsWith('mainnet')) {
    throw new Error('Invalid or missing environment settings: Mainnet Blockfrost keys are rejected; use Cardano Preprod');
  }
  if (env.BLOCKFROST_URL && /cardano-mainnet\.blockfrost\.io/i.test(env.BLOCKFROST_URL)) {
    throw new Error('Invalid or missing environment settings: Mainnet Blockfrost URL is rejected; use Cardano Preprod');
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

  const explorerBaseUrl = (env.CARDANO_EXPLORER_BASE_URL ?? DEFAULT_CARDANO_EXPLORER_BASE_URL).replace(/\/+$/, '');
  const relayerPkh = env.CARDANO_RELAYER_PKH?.toLowerCase() ?? null;
  const derived = relayerPkh ? derivePortkeyScript(relayerPkh, destinationGenesisHash) : null;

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
  };
}

export function toPublicCardanoConfig(config: CardanoConfig): CardanoPublicConfig {
  return {
    enabled: Boolean(config.policyId && config.scriptAddress && config.relayerPkh),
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
