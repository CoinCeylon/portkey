import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseEnv } from 'node:util';
import { provisionRelayer } from '../scripts/generate-cardano-relayer.ts';
import { CARDANO_PREPROD_GENESIS_HASH, loadCardanoConfig } from '../src/cardano/config.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'portkey-relayer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, '.env.candidate'), [
    'DATABASE_PATH=' + join(dir, 'portkey.sqlite'), 'CARDANO_REDEMPTION_ENABLED=false',
    'PORTKEY_RELAY_DESTINATION_GENESIS_HASH=' + CARDANO_PREPROD_GENESIS_HASH,
  ].join('\n'), { mode: 0o600 });
  const wallet = join(dir, '.env.cardano');
  const route = join(dir, '.env.route');
  // Deliberately invalid BIP-39 words. Never create a real key in these tests.
  const brew = t.mock.fn(() => Array<string>(24).fill('syntheticword'));
  const restore = async () => ({ address: 'public-address', pkh: 'a5'.repeat(28) });
  return { dir, wallet, route, brew, restore };
}

test('fresh provisioning separates private wallet and public route without exposing words or generating twice', async (t) => {
  const f = fixture(t);
  const output = await provisionRelayer(f.dir, f.brew, f.restore);
  assert.equal(JSON.stringify(output).includes('syntheticword'), false);
  for (const file of [f.wallet, f.route]) assert.equal(statSync(file).mode & 0o777, 0o600);
  const wallet = parseEnv(readFileSync(f.wallet, 'utf8'));
  const route = parseEnv(readFileSync(f.route, 'utf8'));
  assert.deepEqual(Object.keys(wallet).sort(), ['CARDANO_RELAYER_MNEMONIC', 'CARDANO_RELAYER_PKH']);
  assert.deepEqual(route, { PORTKEY_RELAY_DESTINATION_POLICY_ID: output.policyId, CARDANO_SCRIPT_ADDRESS: output.scriptAddress });
  assert.equal(loadCardanoConfig({ ...wallet, ...route }).relayerPkh, output.pkh);
  await assert.rejects(provisionRelayer(f.dir, f.brew, f.restore));
  assert.equal(f.brew.mock.callCount(), 1);
});

test('a derivation failure preserves the original wallet and blocks a retry', async (t) => {
  const f = fixture(t);
  await assert.rejects(provisionRelayer(f.dir, f.brew, async () => { throw new Error('offline'); }), /offline/);
  assert.ok(readFileSync(f.wallet, 'utf8').includes('syntheticword'));
  assert.equal(existsSync(f.route), false);
  await assert.rejects(provisionRelayer(f.dir, f.brew, f.restore));
  assert.equal(f.brew.mock.callCount(), 1);
});

for (const file of ['.env.route', 'portkey.sqlite', 'portkey.sqlite-wal', 'portkey.sqlite-shm']) {
  test(`pre-existing ${file} prevents fresh relayer generation`, async (t) => {
    const f = fixture(t);
    writeFileSync(join(f.dir, file), 'preserve');
    await assert.rejects(provisionRelayer(f.dir, f.brew, f.restore));
    assert.equal(f.brew.mock.callCount(), 0);
    assert.equal(existsSync(f.wallet), false);
  });
}
