import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync, webcrypto } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { hash32 } from '../../../../contracts/midnight/src/finality.ts';
import { createLocalIndexer, localNetworkConfig, localNodeRpc } from '../../../../contracts/midnight/src/local-network.ts';
import { readFinalizedPurchasePermit } from '../../../../contracts/midnight/src/portkey.ts';
import type { PurchasePermitV1, SignedPurchaseAuthorizationV1 } from '../../../../packages/shared-types/purchase-permit.ts';
import { openDatabase } from '../../src/db.ts';
import { createPurchaseRelay } from '../../src/purchase-relay.ts';
import { canonicalMessage, fixtureSigningKey, route as syntheticRoute, ttlMs } from '../support/relay-fixture.ts';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../../scripts/purchase-relay.ts', import.meta.url));
const knownPermit: PurchasePermitV1 = {
  sourceGenesisHash: '9bfc84eb42031c2406bb0eda8d3a397a4f81744b7124337a267205784b45cd9c',
  sourceContractAddress: '8188a23a5c9193bb0acd6457d45b15c831e75b1f12d2590674375739aa182b0d',
  permitId: '6fb612137a29955f02bff1f6241434f9d98c1526923b724626c29f501dfecd91',
  eventId: '0262276f-e738-4d29-80d8-7fb984d7fea0',
  tierId: 'df96be6f-59bb-40e9-921e-8e4ed62b9b6c',
  buyerPaymentKeyHash: '11'.repeat(28),
  protocolVersion: 1, quantity: 1,
};
const b4Address = 'd5e0c0a1b4b6b97f05b452b84a08ff4c82583f18912150419030c4893658a7a3';
const destination = {
  destinationGenesisHash: syntheticRoute.destinationGenesisHash,
  destinationPolicyId: syntheticRoute.destinationPolicyId,
};

async function withRpc<T>(
  responses: Record<string, unknown>, run: (url: string) => Promise<T>,
): Promise<T> {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { method } = JSON.parse(Buffer.concat(chunks).toString()) as { method: string };
    if (!Object.hasOwn(responses, method)) {
      response.writeHead(503).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ result: responses[method] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('real finalized B5.1 permit produces a verified B5.2 signature and survives concurrent CLI requests and restart',
  { timeout: 240_000 }, async (t) => {
    const config = localNetworkConfig('http://127.0.0.1:6300');
    const indexer = createLocalIndexer(config);
    let verifiedBlock;
    try {
      const { permit, block } = await readFinalizedPurchasePermit(config.node, indexer, knownPermit);
      assert.deepEqual(permit, knownPermit);
      assert.ok(block.height >= 9054);
      const canonical = await localNodeRpc(config.node, 'chain_getBlockHash', [block.height]).then(hash32);
      assert.equal(block.hash, canonical);
      verifiedBlock = block;
      t.diagnostic(`Read canonical finalized Midnight block ${block.height}`);
    } finally {
      await indexer.dispose();
    }

    const directory = await mkdtemp(join(tmpdir(), 'portkey-relay-devnet-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const keyFile = join(directory, 'relay.pem');
    const databasePath = join(directory, 'relay.sqlite');
    const { privateKey } = generateKeyPairSync('ed25519');
    const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    await writeFile(keyFile, keyPem, { mode: 0o600 });
    const env = {
      PORTKEY_RELAY_SOURCE_NETWORK: 'undeployed1',
      PORTKEY_RELAY_SOURCE_GENESIS_HASH: knownPermit.sourceGenesisHash,
      PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: knownPermit.sourceContractAddress,
      PORTKEY_RELAY_DESTINATION_GENESIS_HASH: destination.destinationGenesisHash,
      PORTKEY_RELAY_DESTINATION_POLICY_ID: destination.destinationPolicyId,
      PORTKEY_RELAY_EVENT_IDS: knownPermit.eventId,
      PORTKEY_RELAY_DB_PATH: databasePath,
      PORTKEY_RELAY_SIGNING_KEY_FILE: keyFile,
      PORTKEY_MIDNIGHT_NODE_PORT: process.env.PORTKEY_MIDNIGHT_NODE_PORT,
      PORTKEY_MIDNIGHT_INDEXER_PORT: process.env.PORTKEY_MIDNIGHT_INDEXER_PORT,
    };
    async function invoke<T>(args: string[], overrides?: NodeJS.ProcessEnv): Promise<T> {
      const { stdout } = await exec(process.execPath, [cli, ...args], { env: { ...env, ...overrides }, timeout: 45_000 });
      assert.ok(!stdout.includes(keyPem.toString().split('\n')[1]), 'Private key in CLI output');
      return JSON.parse(stdout.trim()) as T;
    }
    const [signed, repeated] = await Promise.all([
      invoke<SignedPurchaseAuthorizationV1>(['authorize-fixture', knownPermit.permitId]),
      invoke<SignedPurchaseAuthorizationV1>(['authorize-fixture', knownPermit.permitId]),
    ]);
    assert.deepEqual(signed, repeated);
    assert.deepEqual(await invoke(['authorize-fixture', knownPermit.permitId]), signed);
    t.diagnostic('Concurrent and restarted CLI invocations returned the same authorization');
    const key = await invoke<{ verificationKey: string }>(['public-key']);
    assert.equal(key.verificationKey, signed.verificationKey);
    const { expiresAtUnixMs, ...fields } = signed.authorization;
    assert.deepEqual(fields, { ...knownPermit, ...destination });
    assert.ok(BigInt(expiresAtUnixMs) > BigInt(Date.now()));
    assert.ok(signed.finalizedBlock.height >= verifiedBlock.height);

    const message = canonicalMessage(signed);
    assert.equal(message.byteLength, 258);
    const verificationKey = await webcrypto.subtle.importKey(
      'raw', Uint8Array.from(Buffer.from(key.verificationKey, 'hex')), 'Ed25519', false, ['verify'],
    );
    const signature = Uint8Array.from(Buffer.from(signed.signature, 'hex'));
    assert.ok(await webcrypto.subtle.verify('Ed25519', verificationKey, signature, Uint8Array.from(message)));
    const tampered = Uint8Array.from(message);
    tampered[161] ^= 1;
    assert.equal(await webcrypto.subtle.verify('Ed25519', verificationKey, signature, tampered), false);

    const hasCode = (code: string) => (error: { stderr?: string }) =>
      error.stderr?.includes(JSON.stringify({ error: code }).slice(0, -1)) === true;
    await assert.rejects(invoke(['authorize-fixture', '00'.repeat(32)]), hasCode('permit_not_finalized'));
    await assert.rejects(invoke(['authorize-fixture', knownPermit.permitId], {
      PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: b4Address,
    }), hasCode('midnight_unavailable'));
    await assert.rejects(invoke(['authorize-fixture', knownPermit.permitId], {
      PORTKEY_RELAY_SOURCE_GENESIS_HASH: 'ff'.repeat(32),
    }), hasCode('midnight_unavailable'));

    const db = openDatabase(databasePath);
    try {
      assert.equal(db.prepare('SELECT count(*) AS count FROM purchase_relay_authorizations').get()?.count, 1);
    } finally {
      db.close();
    }
    t.diagnostic(JSON.stringify({
      sourceNetwork: 'undeployed1', verifiedBlock, authorizationBytes: message.byteLength,
      signatureVerified: true, tamperRejected: true, repeatedAuthorizationIdentical: true, envelope: signed,
    }));
  },
);

test('an indexed but unfinalized permit, an inconsistent indexer and a node outage produce no authorization',
  { timeout: 45_000 }, async () => {
    const config = localNetworkConfig('http://127.0.0.1:6300');
    const priorHeight = 9053;
    const priorHash = await localNodeRpc(config.node, 'chain_getBlockHash', [priorHeight]).then(hash32);
    const indexer = createLocalIndexer(config);
    const db = openDatabase(':memory:');
    const responses = {
      chain_getBlockHash: `0x${knownPermit.sourceGenesisHash}`,
      chain_getFinalizedHead: `0x${priorHash}`,
      chain_getHeader: { number: `0x${priorHeight.toString(16)}` },
    };
    const check = (node: string, code: string) => {
      const relay = createPurchaseRelay({
        db, route: { ...knownPermit, ...destination }, signingKey: fixtureSigningKey(), ttlMs,
        allowedEventIds: [knownPermit.eventId],
        readFinalizedPermit: (permitId) => readFinalizedPurchasePermit(node, indexer, { ...knownPermit, permitId }),
      });
      return assert.rejects(relay.authorize(knownPermit.permitId), { code });
    };
    try {
      const tip = await indexer.queryBlock();
      assert.ok(tip && tip.height >= 9054, 'Indexer already contains the real permit');
      await withRpc(responses, (url) => check(url, 'permit_not_finalized'));
      await withRpc({ ...responses, chain_getFinalizedHead: `0x${'00'.repeat(32)}` }, (url) => check(url, 'midnight_unavailable'));
      await withRpc({}, (url) => check(url, 'midnight_unavailable'));
      assert.equal(db.prepare('SELECT count(*) AS count FROM purchase_relay_authorizations').get()?.count, 0);
    } finally {
      db.close();
      await indexer.dispose();
    }
  },
);
