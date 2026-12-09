import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress,
} from '@midnight-ntwrk/compact-runtime';
import { Contract, ledger } from '../managed/counter/contract/index.js';

test('the generated counter starts at zero and increments its local ledger', async () => {
  const contract = new Contract<undefined>({});
  const coinPublicKey = '0'.repeat(64);
  const initial = await contract.initialState(
    createConstructorContext(undefined, coinPublicKey),
  );
  const context = createCircuitContext({
    circuitId: 'increment',
    contractAddress: sampleContractAddress(),
    coinPublicKeyOrZswapState: coinPublicKey,
    contractState: initial.currentContractState,
    privateState: undefined,
  });
  assert.equal(ledger(context.callContext.currentQueryContext.state).count, 0n);

  const first = await contract.impureCircuits.increment(context);
  assert.equal(ledger(first.context.callContext.currentQueryContext.state).count, 1n);

  const second = await contract.impureCircuits.increment(first.context);
  assert.equal(ledger(second.context.callContext.currentQueryContext.state).count, 2n);
});
