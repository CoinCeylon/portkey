import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test, type TestContext } from 'node:test';
import { parseEnv } from 'node:util';
import { deriveIssuerCommitment } from '../src/credential-witnesses.ts';

// Only the filesystem, commitment and finality checks are real. No wallet, keys or RPC connections.
const genesis = 'a4'.repeat(32);
const address = 'b1'.repeat(32);
const block = { hash: 'f2'.repeat(32), height: 25 };
const txId = 'ab'.repeat(33);
const secret = 'e7'.repeat(32);
const state = { network: 'undeployed1', indexed: block.hash, version: 1n, attempts: 0, uncertain: false, guard: '' };

mock.module('@midnight-ntwrk/compact-runtime', { namedExports: { sampleSigningKey: () => 'synthetic-authority' } });
mock.module('../src/local-network.ts', { namedExports: {
  localNetworkConfig: () => ({ node: 'offline' }),
  createLocalIndexer: () => ({ queryBlock: () => ({ ...block, hash: state.indexed }), dispose() {} }),
  localNodeRpc: async (_: string, method: string) => {
    switch (method) {
      case 'system_chain': return state.network;
      case 'chain_getBlockHash': return genesis;
      case 'chain_getFinalizedHead': return block.hash;
      case 'chain_getHeader': return { number: '0x19' };
      default: throw new Error('Unexpected RPC');
    }
  },
  withLocalWallet: (run: () => Promise<void>) => run(),
} });
mock.module('../src/portkey.ts', { namedExports: {
  createPortkeyIssuer: () => ({
    async deploy(authority: string) {
      state.attempts++;
      assert.equal(authority, 'synthetic-authority');
      assert.equal(readFileSync(state.guard, 'utf8'), JSON.stringify(authority));
      assert.equal(statSync(state.guard).mode & 0o777, 0o600);
      if (state.uncertain) throw new Error('Lost response');
      return { era: 'v9', status: 'SucceedEntirely', contractAddress: address, txId, blockHeight: block.height, blockHash: block.hash };
    },
    dispose() {},
  }),
  readConfirmedPortkey: () => ({ block, ledger: {
    permitProtocolVersion: state.version, issuerCommitment: deriveIssuerCommitment(Buffer.from(secret, 'hex')),
  } }),
} });
const { runDemo } = await import('../src/deploy-demo.ts');

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'portkey-deploy-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const receipt = join(dir, '.env.deployment');
  const guard = join(dir, 'maintenance.key');
  Object.assign(state, { guard, network: 'undeployed1', indexed: block.hash, version: 1n, attempts: 0, uncertain: false });
  const output: string[] = [];
  t.mock.method(console, 'log', (message: string) => { output.push(message); });
  const env = { DATABASE_PATH: join(dir, 'portkey.sqlite'), PORTKEY_RELAY_SOURCE_NETWORK: 'undeployed1',
    PORTKEY_RELAY_SOURCE_GENESIS_HASH: genesis, PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX: secret };
  return { dir, env, receipt, guard, output, deploy: () => runDemo(['deploy-once'], env) };
}

test('one deployment writes an exclusive guard before submission and a private receipt with both addresses', async (t) => {
  const f = fixture(t);
  await f.deploy();
  const receipt = readFileSync(f.receipt, 'utf8');
  assert.equal(statSync(f.receipt).mode & 0o777, 0o600);
  assert.ok(receipt.startsWith(`# undeployed1 ${genesis} tx ${txId} block ${block.height} ${block.hash}\n`));
  assert.deepEqual(parseEnv(receipt), { PORTKEY_MIDNIGHT_CONTRACT_ADDRESS: address, PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: address });
  await assert.rejects(f.deploy());
  assert.equal(state.attempts, 1);
  assert.equal(readFileSync(f.receipt, 'utf8'), receipt);
  assert.equal(f.output.length, 1);
  assert.deepEqual(JSON.parse(f.output[0]), { genesis, address, txId, height: block.height });
});

test('lost submission response preserves the authority and prevents an independent deployment', async (t) => {
  const f = fixture(t);
  state.uncertain = true;
  await assert.rejects(f.deploy(), /Lost response/);
  state.uncertain = false;
  await assert.rejects(f.deploy());
  assert.equal(state.attempts, 1);
  assert.equal(existsSync(f.receipt), false);
  assert.equal(readFileSync(f.guard, 'utf8'), JSON.stringify('synthetic-authority'));
});

test('network, genesis, canonical block and directory checks precede any deployment', async (t) => {
  const f = fixture(t);
  state.network = 'other';
  await assert.rejects(f.deploy());
  state.network = 'undeployed1';
  await assert.rejects(runDemo(['deploy-once'], { ...f.env, PORTKEY_RELAY_SOURCE_GENESIS_HASH: address }));
  state.indexed = address;
  await assert.rejects(f.deploy());
  state.indexed = block.hash;
  chmodSync(f.dir, 0o750);
  await assert.rejects(f.deploy());
  assert.equal(state.attempts, 0);
  assert.equal(existsSync(f.guard), false);
});

for (const file of ['portkey.sqlite', 'portkey.sqlite-wal', 'portkey.sqlite-shm', '.env.deployment', 'maintenance.key']) {
  test(`deployment refuses existing ${file}`, async (t) => {
    const f = fixture(t);
    const prior = join(f.dir, file);
    writeFileSync(prior, 'preserve');
    await assert.rejects(f.deploy());
    assert.equal(readFileSync(prior, 'utf8'), 'preserve');
    assert.equal(state.attempts, 0);
  });
}

test('verification requires matching addresses, issuer commitment and protocol without creating files', async (t) => {
  const f = fixture(t);
  const env = { ...f.env, PORTKEY_MIDNIGHT_CONTRACT_ADDRESS: address, PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: address };
  await runDemo(['verify'], env);
  assert.deepEqual(JSON.parse(f.output[0]), { genesis, address, block, version: 1, issuerMatches: true });
  await assert.rejects(runDemo(['verify'], { ...env, PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: genesis }));
  await assert.rejects(runDemo(['verify'], { ...env, PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX: genesis }));
  state.version = 2n;
  await assert.rejects(runDemo(['verify'], env));
  assert.equal(f.output.length, 1);
  assert.equal(state.attempts, 0);
  assert.equal(existsSync(f.guard) || existsSync(f.receipt), false);
});
