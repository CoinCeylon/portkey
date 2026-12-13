import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProviderError, type BlockInfo, type TransactionInfo } from '@meshsdk/core';
import { readCardanoTransaction } from '../src/cardano/confirmation.ts';

const txHash = '28'.repeat(32);
const blockHash = '98'.repeat(32);
const tx: TransactionInfo = {
  hash: txHash, block: blockHash, blockHeight: 100, validContract: true, slot: '1719',
  inputs: [], outputs: [], invalidAfter: '', invalidBefore: '', index: 0, fees: '100000', deposit: '0', size: 500,
};
const block = (height: number, hash: string): BlockInfo => ({
  height, hash, time: 0, slot: String(height), epoch: 1, epochSlot: '1', slotLeader: '', size: 0, txCount: 0,
  output: '0', fees: '0', previousBlock: '', nextBlock: '', confirmations: 0, operationalCertificate: '', VRFKey: '',
});

test('Cardano status requires valid script execution and three canonical blocks including inclusion', async () => {
  let validContract = true;
  let height = 100;
  const provider = {
    fetchTxInfo: async (requested: string) => { assert.equal(requested, txHash); return { ...tx, validContract }; },
    fetchBlockInfo: async (requested: string) => { assert.equal(requested, '100'); return block(100, blockHash); },
    fetchLatestBlock: async () => block(height, height === 100 ? blockHash : 'ab'.repeat(32)),
  };
  for (height = 100; height <= 101; height++) {
    assert.deepEqual(await readCardanoTransaction(provider, txHash), { state: 'awaiting_confirmation' });
  }
  const evidence = { blockHash, blockHeight: 100, confirmations: 3 };
  assert.deepEqual(await readCardanoTransaction(provider, txHash), { state: 'confirmed', ...evidence });
  validContract = false;
  assert.deepEqual(await readCardanoTransaction(provider, txHash), { state: 'failed', ...evidence });
});

test('missing, unavailable and contradictory provider evidence cannot confirm a Cardano transaction', async () => {
  const provider = {
    fetchTxInfo: async () => tx,
    fetchBlockInfo: async () => block(100, blockHash),
    fetchLatestBlock: async () => block(105, '13'.repeat(32)),
  };
  assert.deepEqual(await readCardanoTransaction({ ...provider, fetchTxInfo: async () => {
    throw new ProviderError('not indexed', { kind: 'notFound' });
  } }, txHash), { state: 'awaiting_confirmation' });
  await assert.rejects(readCardanoTransaction({ ...provider, fetchTxInfo: async () => {
    throw new ProviderError('provider unavailable', { kind: 'unavailable' });
  } }, txHash), /unavailable/);
  await assert.rejects(readCardanoTransaction({ ...provider, fetchTxInfo: async () => ({ ...tx, validContract: undefined }) },
    txHash), /inclusion evidence/);
  await assert.rejects(readCardanoTransaction(provider, '18'.repeat(32)), /inclusion evidence/);
  await assert.rejects(readCardanoTransaction({ ...provider, fetchBlockInfo: async () => block(100, '14'.repeat(32)) },
    txHash), /Contradictory/);
});
