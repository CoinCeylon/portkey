import { ProviderError, type BlockfrostProvider } from '@meshsdk/core';
import { CARDANO_PREPROD_CONFIRMATION_DEPTH, type CardanoTransactionObservation } from '../../../../packages/shared-types/cardano.ts';

type ConfirmationProvider = Pick<BlockfrostProvider, 'fetchTxInfo' | 'fetchBlockInfo' | 'fetchLatestBlock'>;
const hash = /^[0-9a-f]{64}$/;

export async function readCardanoTransaction(provider: ConfirmationProvider, txHash: string): Promise<CardanoTransactionObservation> {
  let tx;
  try {
    tx = await provider.fetchTxInfo(txHash);
  } catch (error) {
    if (ProviderError.is(error) && error.kind === 'notFound') return { state: 'awaiting_confirmation' };
    throw error;
  }
  const { blockHeight, block, validContract } = tx;
  if (tx.hash !== txHash || !hash.test(block) || typeof blockHeight !== 'number' ||
      !Number.isSafeInteger(blockHeight) || blockHeight < 0 || typeof validContract !== 'boolean') {
    throw new Error('Missing or mismatched Cardano inclusion evidence');
  }
  // Query by height to distinguish the canonical block from an orphaned block known by hash.
  const [canonical, tip] = await Promise.all([provider.fetchBlockInfo(String(blockHeight)), provider.fetchLatestBlock()]);
  if (canonical.hash !== block || canonical.height !== blockHeight || typeof tip.height !== 'number' ||
      !Number.isSafeInteger(tip.height) || tip.height < blockHeight || !hash.test(tip.hash) ||
      ((tip.height === blockHeight) !== (tip.hash === block))) {
    throw new Error('Contradictory Cardano chain evidence');
  }
  const confirmations = tip.height - blockHeight + 1;
  if (confirmations < CARDANO_PREPROD_CONFIRMATION_DEPTH) return { state: 'awaiting_confirmation' };
  return { state: validContract ? 'confirmed' : 'failed', blockHeight, blockHash: block, confirmations };
}
