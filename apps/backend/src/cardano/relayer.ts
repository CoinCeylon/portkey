// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { BlockfrostProvider, MeshWallet, deserializeAddress, type IFetcher, type IEvaluator, type ISubmitter, type UTxO } from '@meshsdk/core';

export interface SerialTaskQueue {
  enqueue<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * In-process FIFO async mutex so concurrent relayer transactions
 * (MintRegistry, gate Redeem) never spend the same relayer UTxOs simultaneously.
 */
export function createSerialQueue(): SerialTaskQueue {
  let tail: Promise<void> = Promise.resolve();
  return {
    enqueue<T>(fn: () => Promise<T>): Promise<T> {
      const next = tail.then(fn, fn);
      tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
  };
}

export function createPreprodBlockfrostProvider(options: {
  projectId: string | null;
  url: string | null;
}): BlockfrostProvider {
  if (options.url) {
    return new BlockfrostProvider(options.url);
  }
  if (!options.projectId) {
    throw new Error('BLOCKFROST_PROJECT_ID or BLOCKFROST_URL is required for live Cardano Preprod operations');
  }
  if (options.projectId.startsWith('mainnet')) {
    throw new Error('Mainnet Blockfrost project IDs are rejected; Portkey targets Preprod only');
  }
  return new BlockfrostProvider(options.projectId);
}

export interface RelayerWalletHandle {
  address: string;
  pkh: string;
  getUtxos(): Promise<UTxO[]>;
  signTx(unsignedTxHex: string, partialSign?: boolean): Promise<string>;
}

export async function createRelayerWallet(
  mnemonicWords: string[],
  provider?: IFetcher & ISubmitter,
): Promise<RelayerWalletHandle> {
  const wallet = new MeshWallet({
    networkId: 0,
    ...(provider ? { fetcher: provider, submitter: provider } : {}),
    key: {
      type: 'mnemonic',
      words: mnemonicWords,
    },
  });
  await wallet.init();
  const networkId = await wallet.getNetworkId();
  if (networkId !== 0) {
    throw new Error(`Relayer wallet networkId must be 0 (Preprod); got ${networkId}`);
  }
  const address = await wallet.getChangeAddress();
  if (!address.startsWith('addr_test1')) {
    throw new Error('Relayer wallet address must be a Cardano Preprod testnet address (addr_test1...)');
  }
  const deserialized = deserializeAddress(address);
  const pkh = deserialized.pubKeyHash.toLowerCase();
  if (!/^[0-9a-f]{56}$/.test(pkh)) {
    throw new Error('Failed to derive relayer 28-byte payment key hash');
  }
  return {
    address,
    pkh,
    getUtxos: () => wallet.getUtxos(),
    signTx: (unsignedTxHex: string, partialSign = true) => wallet.signTx(unsignedTxHex, partialSign),
  };
}

export function lovelaceOfUtxo(utxo: UTxO): bigint {
  const entry = utxo.output.amount.find((a) => a.unit === 'lovelace');
  return entry ? BigInt(entry.quantity) : 0n;
}

export function isPureLovelaceUtxo(utxo: UTxO): boolean {
  return utxo.output.amount.length === 1 && utxo.output.amount[0]?.unit === 'lovelace';
}

export function selectRelayerCollateral(utxos: UTxO[]): UTxO {
  const pure = utxos
    .filter((u) => isPureLovelaceUtxo(u) && lovelaceOfUtxo(u) >= 2_000_000n)
    .sort((a, b) => Number(lovelaceOfUtxo(a) - lovelaceOfUtxo(b)));
  const ideal = pure.find((u) => lovelaceOfUtxo(u) >= 5_000_000n);
  if (ideal) return ideal;
  if (pure[0]) return pure[0];
  throw new Error('Relayer wallet needs at least one pure-tADA UTxO (>= 2 tADA, ideally 5 tADA) for collateral');
}

export type BlockfrostLikeProvider = IFetcher & IEvaluator & ISubmitter;
