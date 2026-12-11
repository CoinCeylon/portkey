import { setTimeout as delay } from 'node:timers/promises';
import { createLocalIndexer, localNetworkConfig, localNodeRpc } from './local-network.ts';
import { readFinalizedPurchasePermit } from './portkey.ts';

export function createLocalRelayPermitReader(
  source: { sourceNetwork: 'undeployed1'; sourceGenesisHash: string; sourceContractAddress: string },
  config = localNetworkConfig('http://127.0.0.1:6300'),
) {
  const { sourceNetwork, sourceGenesisHash, sourceContractAddress } = source;
  return async (permitId: string) => {
    if (await localNodeRpc(config.node, 'system_chain') !== sourceNetwork) {
      throw new Error('Unexpected Midnight source network');
    }
    const indexer = createLocalIndexer(config);
    const deadline = new AbortController();
    try {
      return await Promise.race([
        readFinalizedPurchasePermit(config.node, indexer, { sourceGenesisHash, sourceContractAddress, permitId }),
        delay(15_000, undefined, { signal: deadline.signal, ref: false }).then(() => {
          throw new Error('Timed out reading finalized Midnight state');
        }),
      ]);
    } finally {
      deadline.abort();
      await indexer.dispose();
    }
  };
}
