import type { ContractAddress } from '@midnight-ntwrk/compact-runtime';
import type { PublicDataProvider } from '@midnightntwrk/midnight-js/types';
import { localNodeRpc, openLocalWallet } from './local-network.ts';
import { createPortkeyIssuer, readPortkeyLedger } from './portkey.ts';

function hash32(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:0x)?[a-f0-9]{64}$/i.test(value)) {
    throw new Error('Expected a 32-byte Midnight block hash or commitment');
  }
  return value.replace(/^0x/i, '').toLowerCase();
}

export async function readConfirmedPortkey(node: string, indexer: PublicDataProvider, address: ContractAddress) {
  const [finalizedHead, tip] = await Promise.all([
    localNodeRpc(node, 'chain_getFinalizedHead').then(hash32),
    indexer.queryBlock(),
  ]);
  const header = await localNodeRpc(node, 'chain_getHeader', [`0x${finalizedHead}`]);
  const number = (header as { number?: unknown } | null)?.number;
  if (!tip || typeof number !== 'string' || !/^0x[0-9a-f]+$/i.test(number)) {
    throw new Error('Local Midnight finalized block or indexer height is unavailable');
  }
  const finalizedHeight = Number(number);
  if (!Number.isSafeInteger(finalizedHeight)) throw new Error('Invalid Midnight finalized height');
  const height = Math.min(tip.height, finalizedHeight);
  const indexedBlock = tip.height === height ? tip : await indexer.queryBlock({ type: 'blockHeight', blockHeight: height });
  const canonical = height === finalizedHeight
    ? finalizedHead
    : hash32(await localNodeRpc(node, 'chain_getBlockHash', [height]));
  if (!indexedBlock || indexedBlock.height !== height || hash32(indexedBlock.hash) !== canonical) {
    throw new Error('Local Midnight indexer does not match the finalized node chain');
  }
  const ledger = await readPortkeyLedger(indexer, address, { type: 'blockHash', blockHash: indexedBlock.hash });
  return { ledger, block: { hash: canonical, height } };
}

export async function openMidnightIssuer(address: ContractAddress, secret: Uint8Array) {
  if (!/^[a-f0-9]{64}$/.test(address)) throw new Error('Invalid Portkey contract address');
  const { wallet, config } = await openLocalWallet();
  const issuer = createPortkeyIssuer(wallet, config, secret);
  async function close() {
    try {
      await issuer.dispose();
    } finally {
      await wallet.stop();
    }
  }

  try {
    const genesis = hash32(await localNodeRpc(config.node, 'chain_getBlockHash', [0]));
    async function read() {
      const state = await readConfirmedPortkey(config.node, issuer.indexer, address);
      if (!issuer.authorizes(state.ledger.issuerCommitment)) {
        throw new Error('Configured Portkey issuer does not match the deployed contract');
      }
      return state;
    }
    await read();
    return {
      deployment: `undeployed1:${genesis}:${address}`,
      async inspect(commitment: string) {
        const leaf = Buffer.from(hash32(commitment), 'hex');
        const { ledger, block } = await read();
        return { registered: ledger.registeredCredentials.member(leaf), full: ledger.credentials.isFull(), block };
      },
      submit: (commitment: string) => issuer.submitCredential(address, Buffer.from(hash32(commitment), 'hex')),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
