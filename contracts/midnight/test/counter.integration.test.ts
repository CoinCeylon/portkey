import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ledger } from '../managed/counter/contract/index.js';
import { counterArtifacts, deployCounter, incrementCounter } from '../src/counter.ts';
import { createLocalProviders, readLocalContractState, withLocalWallet } from '../src/local-network.ts';

test('deploys the counter, proves increment, and reads the confirmed ledger', { timeout: 300_000 }, async (t) => {
  await withLocalWallet(async (wallet, config) => {
    const providers = createLocalProviders<'increment', undefined>(wallet, config, counterArtifacts);
    t.after(() => providers.publicDataProvider.dispose());
    const deployed = (await deployCounter(providers)).deployTxData.public;
    assert.equal(deployed.status, 'SucceedEntirely');
    assert.equal(deployed.era, 'v9');
    const address = deployed.contractAddress;
    const initial = ledger(await readLocalContractState(providers.publicDataProvider, address, {
      type: 'blockHash', blockHash: deployed.blockHash,
    })).count;
    assert.equal(initial, 0n);
    t.diagnostic(`deploy address=${address} txId=${deployed.txId} txHash=${deployed.txHash} blockHeight=${deployed.blockHeight} count=${initial}`);

    let completedProofs = 0;
    const increment = (await incrementCounter({
      ...providers,
      proofProvider: {
        supportedEras: ['v9'],
        async proveTx(...args) {
          const proven = await providers.proofProvider.proveTx(...args);
          completedProofs++;
          return proven;
        },
      },
    }, address)).public;

    assert.equal(completedProofs, 1);
    assert.equal(increment.status, 'SucceedEntirely');
    assert.equal(increment.era, 'v9');
    assert.ok(increment.txId && increment.txHash && increment.blockHash);
    assert.ok(increment.blockHeight >= deployed.blockHeight);

    const confirmed = ledger(await readLocalContractState(providers.publicDataProvider, address, {
      type: 'blockHash', blockHash: increment.blockHash,
    })).count;
    assert.equal(confirmed, 1n);
    t.diagnostic(`increment txId=${increment.txId} txHash=${increment.txHash} blockHeight=${increment.blockHeight} blockHash=${increment.blockHash} proofs=${completedProofs} count=${confirmed}`);
  });
});
