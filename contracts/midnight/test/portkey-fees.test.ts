import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { MidnightNotSubmitted, withFeeWallet } from '../src/fee-wallet.ts';

function location(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'portkey-fee-wallet-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'fees.sqlite');
}

test('the issuer and companion in separate processes cannot spend concurrently', async t => {
  const path = location(t);
  await withFeeWallet(async (send, finalized) => {
    send();
    const url = new URL('../src/fee-wallet.ts', import.meta.url);
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { withFeeWallet, MidnightNotSubmitted } from '${url.href}';
      try {
        await withFeeWallet(async () => { process.exitCode = 2; }, { path: process.argv[1], waitMs: 0 });
      } catch (err) {
        if (!(err instanceof MidnightNotSubmitted)) throw err;
      }`, path], { timeout: 5000, env: {} });
    assert.equal(child.status, 0);
    finalized();
  }, { path });
  await withFeeWallet(async (send, finalized) => { send(); finalized(); }, { path, waitMs: 0 });
});

test('pre-submit failures release immediately, ambiguous sends survive reopening and expired owners cannot send', async t => {
  let time = 1000;
  const options = { path: location(t), now: () => time, waitMs: 0 };
  await assert.rejects(withFeeWallet(async () => { throw Error(); }, options), MidnightNotSubmitted);
  await assert.rejects(withFeeWallet(async send => { send(); throw Error('lost acknowledgment'); }, options), /lost acknowledgment/);
  await assert.rejects(withFeeWallet(async () => {}, options), MidnightNotSubmitted);
  time += 18 * 60_000;
  await withFeeWallet(async staleSend => {
    time += 18 * 60_000;
    await withFeeWallet(async (send, finalized) => {
      assert.throws(staleSend, /lease lost/);
      send();
      finalized();
    }, options);
  }, options);
});
