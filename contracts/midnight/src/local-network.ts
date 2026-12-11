import { ContractState, type ContractAddress } from '@midnight-ntwrk/compact-runtime';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import type { BlockHashConfig, MidnightProviders, PrivateStateId, PublicDataProvider } from '@midnightntwrk/midnight-js/types';
import {
  inMemoryPrivateStateProvider,
  LocalTestConfiguration,
  logger,
  MidnightWalletProvider,
  syncWallet,
} from '@midnightntwrk/testkit-js';

// Keep wallet diagnostics out of servers and student client output.
logger.level = 'silent';

function port(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} must be a TCP port number`);
  }
  return value;
}

export function localNetworkConfig(proofServerUrl = process.env.MIDNIGHT_PROOF_SERVER_URL ?? 'http://127.0.0.1:6300') {
  const proofServer = new URL(proofServerUrl);
  if (proofServer.protocol !== 'http:' || proofServer.hostname !== '127.0.0.1' ||
      proofServer.username || proofServer.password || proofServer.pathname !== '/' ||
      proofServer.search || proofServer.hash) {
    throw new Error('MIDNIGHT_PROOF_SERVER_URL must be an HTTP loopback origin at 127.0.0.1');
  }

  return new LocalTestConfiguration({
    node: port('PORTKEY_MIDNIGHT_NODE_PORT', 19944),
    indexer: port('PORTKEY_MIDNIGHT_INDEXER_PORT', 18088),
    proofServer: Number(proofServer.port || 80),
  });
}

export async function localNodeRpc(node: string, method: string, params: readonly unknown[] = []): Promise<unknown> {
  const endpoint = new URL(node);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.origin !== node) {
    throw new Error('Expected a local Midnight node RPC origin');
  }
  const response = await fetch(node, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(5_000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Local Midnight node returned HTTP ${response.status}`);
  const body: { result?: unknown; error?: unknown } = await response.json();
  if (body.error || body.result === undefined) throw new Error(`Local Midnight node rejected ${method}`);
  return body.result;
}

async function verifyLocalServices(config: LocalTestConfiguration): Promise<void> {
  const [chainName, proof] = await Promise.all([
    localNodeRpc(config.node, 'system_chain'),
    fetch(`${config.proofServer}/version`, { signal: AbortSignal.timeout(5_000), redirect: 'error' }),
  ]);
  if (chainName !== 'undeployed1') throw new Error(`Expected the undeployed1 development chain at ${config.node}`);
  if (!proof.ok || (await proof.text()).trim() !== '9.0.2') {
    throw new Error(`Expected proof server 9.0.2 at ${config.proofServer} (HTTP ${proof.status})`);
  }
}

export async function openLocalWallet(proofServerUrl?: string) {
  const config = localNetworkConfig(proofServerUrl);
  const genesisSeed = process.env.PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED?.trim();
  if (!genesisSeed || !/^[\da-f]{64}$/i.test(genesisSeed)) {
    throw new Error('Set PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED to the development genesis wallet seed');
  }

  await verifyLocalServices(config);
  const wallet = await MidnightWalletProvider.build(logger, config, genesisSeed);
  try {
    await wallet.start(false);
    await syncWallet(wallet.wallet, 1_000, 120_000);
    return { wallet, config };
  } catch (error) {
    await wallet.stop();
    throw error;
  }
}

export async function withLocalWallet<T>(
  run: (wallet: MidnightWalletProvider, config: LocalTestConfiguration) => Promise<T>,
  proofServerUrl?: string,
): Promise<T> {
  const { wallet, config } = await openLocalWallet(proofServerUrl);
  try {
    return await run(wallet, config);
  } finally {
    await wallet.stop();
  }
}

export function createLocalProviders<CircuitId extends string, PrivateState>(
  wallet: MidnightWalletProvider,
  config: LocalTestConfiguration,
  artifactPath: string,
) {
  const zkConfigProvider = new NodeZkConfigProvider<CircuitId>(artifactPath);
  return {
    config: { networkId: config.networkId, ttlSeconds: 900 },
    privateStateProvider: inMemoryPrivateStateProvider<PrivateStateId, PrivateState>(),
    publicDataProvider: createLocalIndexer(config),
    zkConfigProvider,
    proofProvider: httpClientProofProvider({ url: config.proofServer, zkConfigProvider }),
    walletProvider: wallet,
    midnightProvider: wallet,
  } satisfies MidnightProviders<CircuitId, PrivateStateId, PrivateState>;
}

export function createLocalIndexer(config: LocalTestConfiguration) {
  return indexerPublicDataProvider({ queryURL: config.indexer, subscriptionURL: config.indexerWS });
}

export async function readLocalContractState(
  indexer: PublicDataProvider,
  address: ContractAddress,
  block?: BlockHashConfig,
) {
  const read = await indexer.queryContractState(address, block);
  if (!read || read.contractState.era !== 'v9') {
    throw new Error(`Indexer did not return Ledger 9 state for contract ${address}`);
  }
  return read.contractState.deserialize({ v9: ContractState }).data;
}
