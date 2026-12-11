import type { PublicDataProvider } from '@midnightntwrk/midnight-js/types';
import { localNodeRpc } from './local-network.ts';

export function hash32(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:0x)?[a-f0-9]{64}$/i.test(value)) {
    throw new Error('Expected a 32-byte Midnight block hash or commitment');
  }
  return value.replace(/^0x/i, '').toLowerCase();
}

export async function indexedFinalizedBlock(node: string, indexer: PublicDataProvider) {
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
  return { hash: canonical, indexedHash: indexedBlock.hash, height };
}
