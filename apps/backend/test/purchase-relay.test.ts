import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../src/db.ts';
import { loadPurchaseRelayConfig } from '../src/purchase-relay-config.ts';
import { readRelaySigningKey, relayVerificationKey } from '../src/purchase-relay-key.ts';
import { createPurchaseRelay, verifyPurchaseAuthorization } from '../src/purchase-relay.ts';
import signedVector from '../../../tests/purchase-authorization-v1.fixture.json' with { type: 'json' };
import permitVector from '../../../tests/purchase-permit-v1.fixture.json' with { type: 'json' };
import {
  canonicalMessage, finalizedBlock, fixtureSigningKey, fixtureTime, permit, route, ttlMs, verifyRaw,
} from './support/relay-fixture.ts';

const signingKey = fixtureSigningKey();
const otherKey = generateKeyPairSync('ed25519').privateKey;
const present = async () => ({ permit, block: finalizedBlock });

function fixture(t: { after(cleanup: () => void): void }) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const options = { db, route, signingKey, ttlMs, allowedEventIds: [permit.eventId], now: () => fixtureTime };
  return { db, options, relay: createPurchaseRelay({ ...options, readFinalizedPermit: present }) };
}

function count(db: ReturnType<typeof openDatabase>) {
  return db.prepare('SELECT count(*) AS count FROM purchase_relay_authorizations').get()?.count;
}

test('authorized finalized permit produces the existing wire fixture and exact Ed25519 signature', async (t) => {
  const { db, relay } = fixture(t);
  const signed = await relay.authorize(permit.permitId);
  assert.deepEqual(signed.authorization, permitVector.authorization);
  assert.equal(signed.verificationKey, signedVector.verificationKey);
  assert.equal(signed.signature, signedVector.signature);
  assert.equal(signed.verificationKey.length, 64);
  assert.equal(signed.signature.length, 128);
  const message = canonicalMessage(signed);
  assert.equal(message.length, 258);
  assert.equal(Buffer.from(message).toString('hex'), permitVector.relaySigningMessageHex);
  assert.ok(verifyRaw(signedVector.verificationKey, message, signed.signature));
  assert.ok(verifyPurchaseAuthorization(signed, signedVector.verificationKey, BigInt(fixtureTime)));
  assert.equal(count(db), 1);
});

test('each signed field and the domain are cryptographically bound', async (t) => {
  const { relay } = fixture(t);
  const signed = await relay.authorize(permit.permitId);
  const message = canonicalMessage(signed);
  for (const offset of [0, 32, 33, 65, 97, 129, 145, 161, 189, 190, 222, 250]) {
    const changed = new Uint8Array(message);
    changed[offset] ^= 1;
    assert.equal(verifyRaw(signed.verificationKey, changed, signed.signature), false, `offset ${offset}`);
  }
  const withBuyer = { ...signed, authorization: { ...signed.authorization, buyerPaymentKeyHash: 'ed'.repeat(28) } };
  const now = BigInt(fixtureTime);
  assert.equal(verifyPurchaseAuthorization(withBuyer, signed.verificationKey, now), false);
  assert.equal(verifyPurchaseAuthorization({ ...signed, signature: '00'.repeat(64) }, signed.verificationKey, now), false);
  assert.equal(verifyPurchaseAuthorization(signed, relayVerificationKey(otherKey), now), false);
  assert.equal(verifyPurchaseAuthorization(signed, signed.verificationKey, BigInt(signed.authorization.expiresAtUnixMs)), false);
});

test('malformed and absent permits cannot issue an authorization', async (t) => {
  const { options, db } = fixture(t);
  let called = false;
  const relay = createPurchaseRelay({
    ...options,
    readFinalizedPermit: async () => { called = true; return { block: finalizedBlock }; },
  });
  await assert.rejects(relay.authorize('AB'.repeat(32)), { code: 'invalid_permit_id' });
  assert.equal(called, false);
  await assert.rejects(relay.authorize('ab'.repeat(32)), { code: 'permit_not_finalized' });
  assert.equal(called, true);
  assert.equal(count(db), 0);
});

test('unexpected source identity, unsupported protocol and invalid permit bindings fail closed', async (t) => {
  const { options, db } = fixture(t);
  for (const changed of [
    { sourceContractAddress: '12'.repeat(32) }, { sourceGenesisHash: '12'.repeat(32) },
    { permitId: '12'.repeat(32) }, { protocolVersion: 2 as 1 }, { quantity: 2 as 1 },
    { buyerPaymentKeyHash: '12'.repeat(27) }, { tierId: 'not-a-uuid' },
  ]) {
    const relay = createPurchaseRelay({
      ...options,
      readFinalizedPermit: async () => ({ permit: { ...permit, ...changed }, block: finalizedBlock }),
    });
    await assert.rejects(relay.authorize(permit.permitId), { code: 'permit_mismatch' });
  }
  const wrongEvent = { ...permit, eventId: '22a8418b-e10c-401e-a834-13fc6b77e527' };
  const relay = createPurchaseRelay({
    ...options, readFinalizedPermit: async () => ({ permit: wrongEvent, block: finalizedBlock }),
  });
  await assert.rejects(relay.authorize(permit.permitId), { code: 'event_not_allowed' });
  assert.equal(count(db), 0);
});

test('a saved authorization cannot be returned without a live consistent finalized read', async (t) => {
  const { options, relay } = fixture(t);
  await relay.authorize(permit.permitId);
  const outages = [
    async () => { throw new Error('Node offline'); },
    async () => { throw new Error('Indexer offline'); },
    async () => ({ permit, block: { ...finalizedBlock, hash: 'cd'.repeat(32) } }),
    async () => ({ permit, block: { ...finalizedBlock, height: finalizedBlock.height - 1 } }),
    async () => ({ permit, block: { ...finalizedBlock, height: -1 } }),
  ];
  for (const readFinalizedPermit of outages) {
    const recovering = createPurchaseRelay({ ...options, readFinalizedPermit });
    await assert.rejects(recovering.authorize(permit.permitId), { code: 'midnight_unavailable' });
  }
  const disappeared = createPurchaseRelay({ ...options, readFinalizedPermit: async () => ({ block: finalizedBlock }) });
  await assert.rejects(disappeared.authorize(permit.permitId), { code: 'permit_not_finalized' });
});

test('event pins forbid a second deployment or policy, even for a different permit or tier', async (t) => {
  const { options, db, relay } = fixture(t);
  await relay.authorize(permit.permitId);
  const anotherPermit = { ...permit, permitId: 'de'.repeat(32), tierId: '22a8418b-e10c-401e-a834-13fc6b77e527' };
  for (const changed of [
    { sourceContractAddress: 'ed'.repeat(32) }, { sourceGenesisHash: 'ed'.repeat(32) },
    { destinationGenesisHash: 'ed'.repeat(32) }, { destinationPolicyId: 'ed'.repeat(28) },
  ]) {
    const conflicting = createPurchaseRelay({
      ...options, route: { ...route, ...changed },
      readFinalizedPermit: async () => ({ permit: { ...anotherPermit, ...changed }, block: finalizedBlock }),
    });
    await assert.rejects(conflicting.authorize(anotherPermit.permitId), { code: 'route_conflict' });
  }
  const otherSigner = createPurchaseRelay({ ...options, readFinalizedPermit: present, signingKey: otherKey });
  await assert.rejects(otherSigner.authorize(permit.permitId), { code: 'route_conflict' });
  assert.equal(count(db), 1);
});

test('concurrent requests and a restart recover exactly one authorization', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'portkey-relay-unit-'));
  const file = join(directory, 'relay.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const options = { route, signingKey, ttlMs, allowedEventIds: [permit.eventId] };
  const db1 = openDatabase(file);
  const db2 = openDatabase(file);
  let saved;
  try {
    const first = createPurchaseRelay({ ...options, db: db1, now: () => fixtureTime, readFinalizedPermit: present });
    const second = createPurchaseRelay({ ...options, db: db2, now: () => fixtureTime + 10, readFinalizedPermit: present });
    const [a, b] = await Promise.all([first.authorize(permit.permitId), second.authorize(permit.permitId)]);
    assert.deepEqual(a, b);
    saved = a;
    assert.equal(count(db1), 1);
  } finally {
    db1.close();
    db2.close();
  }
  const db = openDatabase(file);
  try {
    const recovered = createPurchaseRelay({
      ...options, db, now: () => fixtureTime + 100,
      readFinalizedPermit: async () => ({ permit, block: { height: 101, hash: 'cd'.repeat(32) } }),
    });
    assert.deepEqual(await recovered.authorize(permit.permitId), saved);
    assert.equal(count(db), 1);
    const pem = signingKey.export({ format: 'pem', type: 'pkcs8' }).toString().split('\n')[1];
    assert.ok(!readFileSync(file).includes(pem));
  } finally {
    db.close();
  }
});

test('expired, altered or corrupted persisted authorizations are never replaced automatically', async (t) => {
  const { db, options, relay } = fixture(t);
  const signed = await relay.authorize(permit.permitId);
  const expired = createPurchaseRelay({
    ...options, readFinalizedPermit: present, now: () => Number(signed.authorization.expiresAtUnixMs),
  });
  await assert.rejects(expired.authorize(permit.permitId), { code: 'authorization_expired' });
  for (const changed of [{ buyerPaymentKeyHash: 'ed'.repeat(28) }, { tierId: '22a8418b-e10c-401e-a834-13fc6b77e527' }]) {
    const mismatched = createPurchaseRelay({
      ...options, readFinalizedPermit: async () => ({ permit: { ...permit, ...changed }, block: finalizedBlock }),
    });
    await assert.rejects(mismatched.authorize(permit.permitId), { code: 'authorization_corrupt' });
  }
  db.prepare('UPDATE purchase_relay_authorizations SET signature = ?').run('aa'.repeat(64));
  await assert.rejects(relay.authorize(permit.permitId), { code: 'authorization_corrupt' });
  assert.equal(count(db), 1);
});

test('signing key is owner-only, Ed25519 and isolated from relay configuration', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'portkey-relay-key-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'key.pem');
  const pem = signingKey.export({ format: 'pem', type: 'pkcs8' });
  writeFileSync(file, pem, { mode: 0o600 });
  assert.equal(relayVerificationKey(readRelaySigningKey(file)), signedVector.verificationKey);
  const symlink = join(directory, 'link.pem');
  symlinkSync(file, symlink);
  assert.throws(() => readRelaySigningKey(symlink), /owner-only/);
  chmodSync(file, 0o644);
  assert.throws(() => readRelaySigningKey(file), /owner-only/);
  chmodSync(file, 0o600);
  writeFileSync(file, generateKeyPairSync('ed448').privateKey.export({ format: 'pem', type: 'pkcs8' }));
  assert.throws(() => readRelaySigningKey(file), /Ed25519/);
  const env = {
    PORTKEY_RELAY_SOURCE_NETWORK: 'undeployed1',
    PORTKEY_RELAY_SOURCE_GENESIS_HASH: route.sourceGenesisHash,
    PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: route.sourceContractAddress,
    PORTKEY_RELAY_DESTINATION_GENESIS_HASH: route.destinationGenesisHash,
    PORTKEY_RELAY_DESTINATION_POLICY_ID: route.destinationPolicyId,
    PORTKEY_RELAY_EVENT_IDS: permit.eventId,
    PORTKEY_RELAY_SIGNING_KEY_FILE: file,
    PORTKEY_RELAY_DB_PATH: join(directory, 'relay.sqlite'),
  };
  assert.deepEqual(loadPurchaseRelayConfig(env).route, route);
  assert.equal(loadPurchaseRelayConfig(env).keyFile, file);
  assert.throws(() => loadPurchaseRelayConfig({ ...env, PORTKEY_RELAY_SOURCE_NETWORK: 'mainnet' }),
    /PORTKEY_RELAY_SOURCE_NETWORK/);
  assert.throws(() => loadPurchaseRelayConfig({ ...env, PORTKEY_RELAY_DB_PATH: ':memory:' }), /PORTKEY_RELAY_DB_PATH/);
});
