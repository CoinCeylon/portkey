import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { cardanoGateRedemption } from '../src/cardano/redemption-service.ts';
import { createSerialQueue } from '../src/cardano/relayer.ts';
import type { PreparedCardanoService } from '../src/cardano/routes.ts';
import { openDatabase } from '../src/db.ts';
import { startGateRedemptionWorker } from '../src/gate-redemption-worker.ts';
import { cardanoOwnershipFixture } from './support/cardano-ownership-fixture.ts';
import { pkh, redemptionMeshFixture } from './support/cardano-redemption-mesh.ts';

test('worker configuration requires explicit opt-in, persistent storage and the prepared Cardano service', async (t) => {
  const f = await cardanoOwnershipFixture(t, { organizer: pkh, persistent: true });
  const mesh = redemptionMeshFixture(f.state.assets.get(f.refUnit)![0], f.userOutput);
  const service: PreparedCardanoService = {
    config: f.config, evidence: f.evidence, provider: mesh.provider, relayer: mesh.relayer, queue: createSerialQueue(),
    client: {
      async fetchAddressUtxos() { return []; },
      async fetchScriptUtxos() { return []; },
      async fetchTxInfo() { return { state: 'awaiting_confirmation' }; },
      async submitTx() { throw new Error('Unexpected client submission'); },
    },
  };
  const logs: string[] = [];
  const log = (event: string) => logs.push(event);
  const trueEnv = { CARDANO_REDEMPTION_ENABLED: 'true' };
  assert.equal(cardanoGateRedemption({}, f.app.db, service, {}, log), undefined);
  assert.equal(cardanoGateRedemption({ CARDANO_REDEMPTION_ENABLED: 'false' }, f.app.db, service, {}, log), undefined);
  assert.deepEqual(logs, []);
  assert.equal(cardanoGateRedemption({ CARDANO_REDEMPTION_ENABLED: 'TRUE' }, f.app.db, service, {}, log), undefined);
  assert.equal(cardanoGateRedemption(trueEnv, f.app.db, { ...service, evidence: undefined }, {}, log), undefined);
  assert.equal(cardanoGateRedemption(trueEnv, f.app.db, { ...service, queue: undefined }, {}, log), undefined);
  const ephemeral = openDatabase(':memory:');
  t.after(() => ephemeral.close());
  assert.equal(cardanoGateRedemption(trueEnv, ephemeral, service, {}, log), undefined);
  assert.deepEqual(logs, Array(4).fill('cardano_redemption_configuration_unavailable'));
  const configured = cardanoGateRedemption(trueEnv, f.app.db, service, {}, log);
  assert.deepEqual(configured?.route, f.route);
  assert.equal(configured?.minimumConfirmations, 3);
  assert.equal(configured?.preparationTimeoutMs, 12_000);
});

test('polling stays non-overlapping and shutdown drains the current redemption', async () => {
  let finish!: () => void;
  const blocked = new Promise<void>((resolve) => { finish = resolve; });
  let notify!: () => void;
  const began = new Promise<void>((resolve) => { notify = resolve; });
  let calls = 0;
  const stop = startGateRedemptionWorker(async () => {
    calls++;
    notify();
    await blocked;
    return true;
  }, () => assert.fail('Unexpected worker error'), 1);
  await began;
  await wait(10);
  assert.equal(calls, 1);
  let stopped = false;
  const stopping = stop().then(() => { stopped = true; });
  try {
    await wait(5);
    assert.equal(stopped, false);
  } finally {
    finish();
    await stopping;
  }
  await wait(5);
  assert.equal(calls, 1);
});

test('a failed tick logs once and returns to controlled polling', async () => {
  let resolveNext!: () => void;
  const next = new Promise<void>((resolve) => { resolveNext = resolve; });
  let calls = 0;
  let failures = 0;
  const stop = startGateRedemptionWorker(async () => {
    if (++calls === 1) throw new Error('Transient worker failure');
    resolveNext();
    return false;
  }, () => { failures++; }, 1);
  await next;
  await stop();
  assert.equal(failures, 1);
  assert.equal(calls, 2);
});
