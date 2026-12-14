import type { CardanoWalletChallenge } from '../../../packages/shared-types/wallet-signature.ts';
import { syntheticWallet } from './support/wallet-proof-fixture.ts';
// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { test, type TestContext } from 'node:test';
import { deserializeDatum, serializeAddressObj, serializeData, pubKeyAddress, type UTxO } from '@meshsdk/core';
import { blake2b } from '@noble/hashes/blake2.js';
import { encode } from 'cbor2';
import {
  CIP68_REF_PREFIX,
  CIP68_USER_PREFIX,
} from '../../../packages/sdk/cardano/blueprint.ts';
import {
  computeResalePayouts,
  compareTxInputs,
  decodeEventRegistryDatum,
  decodeTicketRefDatum,
  deriveTicketAssetNames,
  deriveRegistryBeaconName,
  encodeEventRegistryDatum,
  encodeOutputReferencePlutusCbor,
  encodeTicketRefDatum,
  type PlutusDataJson,
} from '../../../packages/sdk/cardano/datum.ts';
import { createApp } from '../src/app.ts';
import { createBlockfrostEvidence } from '../src/cardano/blockfrost-evidence.ts';
import { CARDANO_PREPROD_GENESIS_HASH, buildDemeterPreprodUrl, derivePortkeyScript, loadCardanoConfig, requireLivePurchaseRoute,
  requireMatchingRelayer, requirePreprodNetwork } from '../src/cardano/config.ts';
import { cardanoRouteConflict, insertRoutePin } from '../src/purchase-route.ts';
import type { CardanoChainClient } from '../src/cardano/queries.ts';
import { createPreprodBlockfrostProvider, createSerialQueue } from '../src/cardano/relayer.ts';
import { checkPreprodAtStartup, type CardanoServiceOptions } from '../src/cardano/routes.ts';
import { openDatabase } from '../src/db.ts';
import type { Mailer } from '../src/mail.ts';
import { purchaseFixture } from './support/purchase-fixture.ts';
import type { EventRegistryData } from '../../../packages/shared-types/cardano.ts';

const origin = 'http://localhost:3000';
test('startup retries a transient genesis read once and fails closed on wrong network or repeated outage', async () => {
  let calls = 0;
  const offline = new TypeError('fetch failed', { cause: new Error('timeout') });
  await checkPreprodAtStartup({ async assertPreprod() { if (++calls === 1) throw offline; } });
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(checkPreprodAtStartup({ async assertPreprod() { calls++; throw offline; } }), /fetch failed/);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(checkPreprodAtStartup({ async assertPreprod() { calls++; throw Error('network mismatch'); } }), /network mismatch/);
  assert.equal(calls, 1);
});
const blake2b256 = (data: Uint8Array) => blake2b(data, { dkLen: 32 });
const byronGenesis = 'd4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937';

function signCip8Delegation(
  keyPair: ReturnType<typeof generateKeyPairSync>,
  addressHex: string,
  payload: Uint8Array,
) {
  const pubRaw = Uint8Array.from(Buffer.from(keyPair.publicKey.export({ format: 'jwk' }).x!, 'base64url'));
  const protectedHeaders = encode(
    new Map<number | string, unknown>([[1, -8], ['address', Uint8Array.from(Buffer.from(addressHex, 'hex'))]]),
  );
  const unprotectedHeaders = new Map([['hashed', false]]);
  const signerBody = encode(['Signature1', protectedHeaders, new Uint8Array(0), payload]);
  const sig = Uint8Array.from(sign(null, signerBody, keyPair.privateKey));
  const coseSign1 = encode([protectedHeaders, unprotectedHeaders, payload, sig]);
  const coseKey = encode(new Map<number, unknown>([[1, 1], [3, -8], [-1, 6], [-2, pubRaw]]));
  return {
    signature: Buffer.from(coseSign1).toString('hex'),
    key: Buffer.from(coseKey).toString('hex'),
  };
}

async function httpJson(baseUrl: string, path: string, options: {
  method?: string;
  cookie?: string;
  csrf?: string;
  body?: unknown;
} = {}) {
  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method: options.method ?? 'GET',
    headers: {
      ...((options.method ?? 'GET') !== 'GET' ? { Origin: origin } : {}),
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.cookie ? { Cookie: options.cookie } : {}),
      ...(options.csrf ? { 'X-CSRF-Token': options.csrf } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await res.text();
  return {
    status: res.status,
    cookies: res.headers.getSetCookie(),
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

async function loginPortal(baseUrl: string, otps: Map<string, string>, email: string, portal: 'consumer' | 'organiser' | 'scanner') {
  const reqRes = await httpJson(baseUrl, '/auth/otp/request', { method: 'POST', body: { email, portal } });
  assert.equal(reqRes.status, 202);
  const code = otps.get(email);
  assert.ok(code);
  const verRes = await httpJson(baseUrl, '/auth/otp/verify', { method: 'POST', body: { email, portal, code } });
  assert.equal(verRes.status, 200);
  const cookie = verRes.cookies[0]!.split(';')[0]!;
  return {
    cookie,
    csrf: String(verRes.body.csrfToken),
  };
}

function legacyQr(eventId: string, assetId: string, time: number) {
  const wallet = generateKeyPairSync('ed25519');
  const publicKey = Buffer.from(wallet.publicKey.export({ format: 'jwk' }).x!, 'base64url');
  const address = '60' + Buffer.from(blake2b(publicKey, { dkLen: 28 })).toString('hex');
  const gate = generateKeyPairSync('ed25519');
  const meta = {
    domain: 'portkey:gate-session:v1', assetId, eventId,
    gatePubKey: Buffer.from(gate.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('hex'),
    validUntil: time + 15 * 60_000, walletAddressHex: address,
  };
  const delegation = { ...meta, ...signCip8Delegation(wallet, address, Buffer.from(JSON.stringify(meta))) };
  const sig = sign(null, Buffer.from(`${assetId}|${time}`), gate.privateKey).toString('hex');
  return { v: 1, assetId, eventId, ts: time, sig, delegation };
}

test('a signed legacy QR for a fabricated ticket cannot grant admission without Cardano configuration', async (t) => {
  const f = await purchaseFixture({ purchases: () => ({}), now: () => Date.UTC(2027, 0, 2, 10, 30) });
  t.after(() => f.close());
  const owner = await f.signIn('legacy-scan@example.test');
  const event = await f.createEvent(owner);
  const fabricated = legacyQr(event.id, '90'.repeat(28), Date.UTC(2027, 0, 2, 10, 30));
  const result = await f.request('POST', '/gate/scan', owner, fabricated);
  assert.equal(result.status, 410);
  assert.equal(result.data.error?.code, 'GATE_LEGACY_DISABLED');
  assert.equal((await f.request('POST', `/events/${event.id}/check-ins`, owner, { qr: JSON.stringify(fabricated) })).status, 400);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cardano_gate_redemptions').get()?.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM gate_checkins').get()?.n, 0);
  assert.equal((await f.request('GET', `/cardano/tx/${'78'.repeat(32)}`)).status, 503);
  const disabled = await f.request('POST', '/cardano/resale/cosign', owner, { txHex: '00'.repeat(64) });
  assert.equal(disabled.status, 503);
  assert.equal(disabled.data.error?.code, 'STUDENT_RESALE_DISABLED');
});

test('Preprod configuration requires Shelley genesis, network magic and the exact derived relayer route', () => {
  const relayerPkh = '42'.repeat(28);
  const script = derivePortkeyScript(relayerPkh, CARDANO_PREPROD_GENESIS_HASH);
  const verificationKey = Buffer.from(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('hex');
  const env = {
    BLOCKFROST_PROJECT_ID: 'preprod' + 'a'.repeat(32),
    CARDANO_RELAYER_PKH: relayerPkh, CARDANO_SCRIPT_ADDRESS: script.scriptAddress,
    PORTKEY_RELAY_DESTINATION_POLICY_ID: script.policyId, PORTKEY_PURCHASE_VERIFICATION_KEY: verificationKey,
  };
  const config = loadCardanoConfig(env);
  assert.equal(config.destinationGenesisHash, '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86');
  assert.notEqual(derivePortkeyScript(relayerPkh, byronGenesis).policyId, config.policyId);
  assert.doesNotThrow(() => requirePreprodNetwork({ network_magic: 1 }));
  assert.throws(() => requirePreprodNetwork({ network_magic: 2 }), /network magic/);
  assert.throws(() => requireMatchingRelayer(relayerPkh, '24'.repeat(28)), /mnemonic/);
  assert.throws(() => loadCardanoConfig({ ...env, CARDANO_PREPROD_GENESIS_HASH: byronGenesis }), /Shelley/);
  assert.throws(() => loadCardanoConfig({ ...env, PORTKEY_RELAY_DESTINATION_GENESIS_HASH: byronGenesis }), /Shelley/);
  assert.throws(() => loadCardanoConfig({ ...env, PORTKEY_RELAY_DESTINATION_POLICY_ID: '34'.repeat(28) }), /derived/);
  assert.throws(() => loadCardanoConfig({ ...env, BLOCKFROST_PROJECT_ID: 'preview' + 'a'.repeat(32) }), /Preprod/);
  assert.throws(() => loadCardanoConfig({ ...env, BLOCKFROST_URL: 'https://unapproved.example.test/api/v0' }), /approved/);
  assert.throws(() => loadCardanoConfig({ ...env, PORTKEY_PURCHASE_VERIFICATION_KEY: '00'.repeat(32) }), /verification key/);
  const pin = { sourceGenesisHash: 'a1'.repeat(32), sourceContractAddress: 'b1'.repeat(32),
    destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH, destinationPolicyId: script.policyId, verificationKey };
  assert.doesNotThrow(() => requireLivePurchaseRoute(config, pin));
  assert.throws(() => requireLivePurchaseRoute(config, { ...pin, verificationKey: '13'.repeat(32) }), /inconsistent/);
});

test('an existing Byron route pin stays unchanged and conflicts with the canonical direction', async (t) => {
  const f = await purchaseFixture({ purchases: () => ({}) });
  t.after(() => f.close());
  const owner = await f.signIn('old-route@example.test');
  const event = await f.createEvent(owner);
  const old = { sourceGenesisHash: '01'.repeat(32), sourceContractAddress: '05'.repeat(32),
    destinationGenesisHash: byronGenesis, destinationPolicyId: '12'.repeat(28), verificationKey: '99'.repeat(32) };
  insertRoutePin(f.db, event.id, old);
  assert.equal(cardanoRouteConflict(f.db, event.id, { destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH,
    policyId: '23'.repeat(28), relayVerificationKey: old.verificationKey }), true);
  assert.equal(f.db.prepare('SELECT destination_genesis_hash FROM purchase_relay_events WHERE event_id = ?')
    .get(event.id)?.destination_genesis_hash, byronGenesis);
});

test('datum codecs round-trip TicketRef and EventRegistry through Mesh serializeData/deserializeDatum', () => {
  const eventId = randomUUID();
  const tierId = randomUUID();
  const orgPkh = '11'.repeat(28);
  const holderPkh = '22'.repeat(28);

  for (const status of ['active', 'listed', 'redeemed'] as const) {
    const ref = {
      name: 'Kelaniya Night #1',
      image: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
      description: 'VIP ticket',
      version: 1,
      extra: {
        eventId,
        tierId,
        faceValueLovelace: 7_500_000,
        maxResaleBps: 10_500,
        royaltyBps: 500,
        organizerPkh: orgPkh,
        authorizedHolderPkh: holderPkh,
        studentOnly: true,
        status,
        ...(status === 'listed' ? { askPriceLovelace: 7_875_000 } : {}),
      },
    };
    const cborHex = serializeData(encodeTicketRefDatum(ref), 'JSON');
    const decodedJson = deserializeDatum<PlutusDataJson>(cborHex);
    const decoded = decodeTicketRefDatum(decodedJson);
    assert.deepEqual(decoded, ref);
  }

  const registry = {
    eventId,
    sourceGenesisHash: 'aa'.repeat(32),
    sourceContractAddress: 'bb'.repeat(32),
    relayVerificationKey: 'cc'.repeat(32),
    organizerPkh: orgPkh,
    maxResaleBps: 10_500,
    royaltyBps: 500,
    tiers: [
      { tierId, priceLovelace: 7_500_000, supply: 150, sold: 3, studentOnly: true },
    ],
    consumedPermits: ['dd'.repeat(32)],
  };
  const regCbor = serializeData(encodeEventRegistryDatum(registry), 'JSON');
  const regDecoded = decodeEventRegistryDatum(deserializeDatum<PlutusDataJson>(regCbor));
  assert.deepEqual(regDecoded, registry);
});

test('resale payout math enforces 1 tADA protocol minimum royalty floor and asset naming matches Aiken', () => {
  assert.deepEqual(computeResalePayouts(7_875_000, 500), {
    royaltyLovelace: 1_000_000,
    sellerProceedsLovelace: 6_875_000,
  });
  assert.deepEqual(computeResalePayouts(30_000_000, 500), {
    royaltyLovelace: 1_500_000,
    sellerProceedsLovelace: 28_500_000,
  });
  assert.deepEqual(computeResalePayouts(5_000_000, 0), {
    royaltyLovelace: 0,
    sellerProceedsLovelace: 5_000_000,
  });
  assert.throws(() => computeResalePayouts(1_500_000, 500));

  const outRefCbor = encodeOutputReferencePlutusCbor('ab'.repeat(32), 2);
  assert.equal(outRefCbor[0], 0xd8);
  assert.equal(outRefCbor[1], 0x79);
  const names = deriveTicketAssetNames(blake2b256, 'ab'.repeat(32), 2);
  assert.equal(names.refName.startsWith(CIP68_REF_PREFIX), true);
  assert.equal(names.userName.startsWith(CIP68_USER_PREFIX), true);
  assert.equal(names.refName.length, 64);

  const sorted = [
    { txHash: 'ff'.repeat(32), outputIndex: 0 },
    { txHash: '01'.repeat(32), outputIndex: 3 },
    { txHash: '01'.repeat(32), outputIndex: 1 },
  ].sort(compareTxInputs);
  assert.deepEqual(sorted, [
    { txHash: '01'.repeat(32), outputIndex: 1 },
    { txHash: '01'.repeat(32), outputIndex: 3 },
    { txHash: 'ff'.repeat(32), outputIndex: 0 },
  ]);
});

test('derivePortkeyScript creates Preprod addr_test1 address and rejects Mainnet Blockfrost keys', () => {
  const derived = derivePortkeyScript('11'.repeat(28), CARDANO_PREPROD_GENESIS_HASH);
  assert.equal(derived.policyId.length, 56);
  assert.equal(derived.scriptAddress.startsWith('addr_test1'), true);
  assert.throws(() => loadCardanoConfig({ BLOCKFROST_PROJECT_ID: 'mainnetFakeKey123' }), /Mainnet/i);
});

test('DEMETER_API_KEY derives Demeter Preprod subdomain URL for Mesh BlockfrostProvider and evidence reader', async () => {
  const synthKey = 'blockfrost' + 'd'.repeat(20);
  const expectedUrl = buildDemeterPreprodUrl(synthKey);
  assert.equal(expectedUrl, `https://${synthKey}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`);

  const cfg = loadCardanoConfig({ DEMETER_API_KEY: synthKey });
  assert.equal(cfg.demeterApiKey, synthKey);
  assert.equal(cfg.blockfrostUrl, expectedUrl);

  const provider = createPreprodBlockfrostProvider({ projectId: null, url: null, demeterApiKey: synthKey });
  assert.ok(provider);

  const requested: Array<{ url: string; hasProjectIdHeader: boolean }> = [];
  const evidence = createBlockfrostEvidence({ demeterApiKey: synthKey }, async (input, init) => {
    requested.push({
      url: String(input),
      hasProjectIdHeader: new Headers(init?.headers).has('project_id'),
    });
    return Response.json({ network_magic: 1 });
  });
  await evidence.assertPreprod(new AbortController().signal);
  assert.deepEqual(requested, [{ url: `${expectedUrl}/genesis`, hasProjectIdHeader: false }]);

  assert.throws(() => loadCardanoConfig({ DEMETER_API_KEY: 'invalid.evil.host' }), /Demeter/i);
  assert.throws(() => loadCardanoConfig({ DEMETER_API_KEY: synthKey, BLOCKFROST_URL: 'https://cardano-mainnet.blockfrost.io/api/v0' }), /Demeter/i);
});

test('createSerialQueue serializes async tasks in strict FIFO order despite rejections', async () => {
  const queue = createSerialQueue();
  const events: string[] = [];
  const t1 = queue.enqueue(async () => {
    events.push('t1-start');
    await new Promise((r) => setTimeout(r, 25));
    events.push('t1-end');
    return 1;
  });
  const t2 = queue.enqueue(async () => {
    events.push('t2-fail');
    throw new Error('boom');
  });
  const t3 = queue.enqueue(async () => {
    events.push('t3-start');
    events.push('t3-end');
    return 3;
  });

  assert.equal(await t1, 1);
  await assert.rejects(() => t2, /boom/);
  assert.equal(await t3, 3);
  assert.deepEqual(events, ['t1-start', 't1-end', 't2-fail', 't3-start', 't3-end']);
});

test('Cardano registry and ticket queries remain available while legacy gate records are read-only', async (t: TestContext) => {
  const db = openDatabase(':memory:');
  const otps = new Map<string, string>();
  const mail: Mailer = {
    async sendOtp(address, code) {
      otps.set(address, code);
    },
    async sendInvitation() {},
  };

  const currentTime = Date.UTC(2026, 11, 12, 12, 0, 0);
  const relayerPkh = '4b'.repeat(28);
  const derived = derivePortkeyScript(relayerPkh, CARDANO_PREPROD_GENESIS_HASH);

  // Build buyer CIP-8 signing identity + Preprod enterprise address
  const walletKp = generateKeyPairSync('ed25519');
  const walletPubRaw = Uint8Array.from(Buffer.from(walletKp.publicKey.export({ format: 'jwk' }).x!, 'base64url'));
  const holderPkh = Buffer.from(blake2b(walletPubRaw, { dkLen: 28 })).toString('hex');
  const walletBech32 = serializeAddressObj(pubKeyAddress(holderPkh), 0);

  const assetSuffix = 'aa'.repeat(28);
  const listedSuffix = 'bb'.repeat(28);
  let activeEventId = '';
  let activeTierId = '';
  let registryDatum: EventRegistryData | undefined;
  let registryVisible = false;
  let confirmed = false;
  const blockTime = currentTime / 1000;
  const included = { height: 200, hash: 'ab'.repeat(32), time: blockTime };
  const registryTxHash = '88'.repeat(32);

  const mockClient: CardanoChainClient = {
    async fetchScriptUtxos() {
      if (!activeEventId || !activeTierId) return [];
      const activeCbor = serializeData(
        encodeTicketRefDatum({
          name: 'Student Pass #1',
          version: 1,
          extra: {
            eventId: activeEventId,
            tierId: activeTierId,
            faceValueLovelace: 7_500_000,
            maxResaleBps: 10_500,
            royaltyBps: 500,
            organizerPkh: relayerPkh,
            authorizedHolderPkh: holderPkh,
            studentOnly: true,
            status: 'active',
          },
        }),
        'JSON',
      );
      const listedCbor = serializeData(
        encodeTicketRefDatum({
          name: 'Listed Pass #2',
          version: 1,
          extra: {
            eventId: activeEventId,
            tierId: activeTierId,
            faceValueLovelace: 7_500_000,
            maxResaleBps: 10_500,
            royaltyBps: 500,
            organizerPkh: relayerPkh,
            authorizedHolderPkh: holderPkh,
            studentOnly: true,
            status: 'listed',
            askPriceLovelace: 7_875_000,
          },
        }),
        'JSON',
      );
      const scriptUtxos: UTxO[] = [
        {
          input: { txHash: '12'.repeat(32), outputIndex: 0 },
          output: {
            address: derived.scriptAddress,
            amount: [
              { unit: 'lovelace', quantity: '2000000' },
              { unit: `${derived.policyId}${CIP68_REF_PREFIX}${assetSuffix}`, quantity: '1' },
            ],
            plutusData: activeCbor,
          },
        },
        {
          input: { txHash: '34'.repeat(32), outputIndex: 0 },
          output: {
            address: derived.scriptAddress,
            amount: [
              { unit: 'lovelace', quantity: '2700000' },
              { unit: `${derived.policyId}${CIP68_REF_PREFIX}${listedSuffix}`, quantity: '1' },
              { unit: `${derived.policyId}${CIP68_USER_PREFIX}${listedSuffix}`, quantity: '1' },
            ],
            plutusData: listedCbor,
          },
        },
      ];
      if (registryVisible && registryDatum) {
        scriptUtxos.push({
          input: { txHash: registryTxHash, outputIndex: 1 },
          output: {
            address: derived.scriptAddress,
            amount: [
              { unit: 'lovelace', quantity: '3400000' },
              { unit: derived.policyId + deriveRegistryBeaconName(blake2b256, activeEventId), quantity: '1' },
            ],
            plutusData: serializeData(encodeEventRegistryDatum(registryDatum), 'JSON'),
          },
        });
      }
      return scriptUtxos;
    },
    async fetchAddressUtxos() {
      return [
        {
          input: { txHash: '56'.repeat(32), outputIndex: 0 },
          output: {
            address: walletBech32,
            amount: [
              { unit: 'lovelace', quantity: '5000000' },
              { unit: `${derived.policyId}${CIP68_USER_PREFIX}${assetSuffix}`, quantity: '1' },
            ],
          },
        },
      ];
    },
    async fetchTxInfo() {
      if (!confirmed) return { state: 'awaiting_confirmation' };
      return { state: 'confirmed', blockHeight: 12345, blockHash: '9b'.repeat(32), confirmations: 3 };
    },
    async submitTx() {
      return registryTxHash;
    },
  };

  const redeemTxHash = '99'.repeat(32);
  const queue = createSerialQueue();
  const cardanoOpts: CardanoServiceOptions = {
    config: {
      blockfrostProjectId: 'preprodMock',
      blockfrostUrl: null,
      relayerMnemonicWords: null,
      relayerPkh,
      destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH,
      explorerBaseUrl: 'https://preprod.cexplorer.io',
      referenceRateLkrPerAda: 200,
      scriptCbor: derived.scriptCbor,
      policyId: derived.policyId,
      scriptAddress: derived.scriptAddress,
    },
    client: mockClient,
    queue,
    evidence: {
      async assertPreprod() {},
      async tip() { return confirmed ? { ...included, height: 202, hash: 'ac'.repeat(32) } : included; },
      async blockAt() { return included; },
      async assetExists() { return registryVisible; },
      async assetUtxos(unit) {
        if (!registryVisible || !registryDatum) return [];
        assert.equal(unit, derived.policyId + deriveRegistryBeaconName(blake2b256, activeEventId));
        return [{
          address: derived.scriptAddress, tx_hash: registryTxHash, output_index: 1, block: included.hash,
          block_height: included.height, block_time: included.time,
          amount: [{ unit: 'lovelace', quantity: '3400000' }, { unit, quantity: '1' }],
          inline_datum: serializeData(encodeEventRegistryDatum(registryDatum), 'JSON'),
        }];
      },
    },
    prepareRegistry: async (datum) => {
      registryDatum = datum;
      return { txHash: registryTxHash, signedTx: '80' };
    },
  };

  const app = createApp({
    db,
    mailer: mail,
    frontendOrigin: origin,
    authKey: randomBytes(32),
    secureCookies: false,
    cardano: cardanoOpts,
    now: () => currentTime,
  });
  const server: Server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Check public config
  const cfgRes = await httpJson(baseUrl, '/cardano/config');
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.body.enabled, true);
  assert.equal(cfgRes.body.policyId, derived.policyId);

  // Create event as host & register on Cardano Preprod
  const host = await loginPortal(baseUrl, otps, 'host@campus.test', 'organiser');
  const orgRes = await httpJson(baseUrl, '/organiser/profile', {
    method: 'PUT',
    cookie: host.cookie,
    csrf: host.csrf,
    body: { displayName: 'Campus Host' },
  });
  assert.equal(orgRes.status, 200);
  const createEv = await httpJson(baseUrl, '/events', {
    method: 'POST',
    cookie: host.cookie,
    csrf: host.csrf,
    body: {
      title: 'Kelaniya Gate Test',
      description: 'Testing Cardano gate verification',
      venue: 'Audi',
      city: 'Kelaniya',
      category: 'Campus',
      startsAt: '2026-12-19T19:00:00+05:30',
      endsAt: '2026-12-19T22:00:00+05:30',
      timeZone: 'Asia/Colombo',
      resaleCapBps: 10_500,
      royaltyBps: 500,
      tiers: [{ name: 'Student GA', priceLovelace: 7_500_000, supply: 100, studentOnly: false }],
    },
  });
  assert.equal(createEv.status, 201);
  const createdEvent = createEv.body as unknown as { id: string; tiers: Array<{ id: string }> };
  activeEventId = createdEvent.id;
  activeTierId = createdEvent.tiers[0]!.id;

  for (const body of [{}, { organizerPkh: '11'.repeat(28) }, { organizerAddressHex: '60' + '22'.repeat(28) },
    { organizerAddressHex: '60' + '33'.repeat(28) }, { organizerPkh: '00'.repeat(28) }]) {
    const blocked = await httpJson(baseUrl, `/cardano/events/${activeEventId}/registry`, {
      method: 'POST', cookie: host.cookie, csrf: host.csrf, body,
    });
    assert.equal(blocked.status, 400);
    assert.equal(registryDatum, undefined);
  }
  const organizerWallet = syntheticWallet('organizer registration');
  const requestPath = `/events/${activeEventId}/registration`;
  const challenge = await httpJson(baseUrl, requestPath + '/challenge', {
    method: 'POST', cookie: host.cookie, csrf: host.csrf, body: { addressHex: organizerWallet.addressHex },
  });
  assert.equal(challenge.status, 200);
  const regRes = await httpJson(baseUrl, `/cardano/events/${activeEventId}/registry`, {
    method: 'POST',
    cookie: host.cookie,
    csrf: host.csrf,
    body: organizerWallet.signChallenge(challenge.body as unknown as CardanoWalletChallenge),
  });
  assert.equal(regRes.status, 202);
  assert.equal(regRes.body.phase, 'requested');
  assert.equal(regRes.body.txHash, null);
  await app.locals.eventRegistration.processOne();
  const progress = await httpJson(baseUrl, requestPath, { cookie: host.cookie });
  assert.equal(progress.body.phase, 'cardano_finality');
  assert.equal(progress.body.txHash, '88'.repeat(32));
  const registryPath = `/cardano/events/${activeEventId}/registry`;
  for (const visible of [false, true]) {
    registryVisible = visible;
    const observed = await httpJson(baseUrl, registryPath);
    assert.equal(observed.body.state, 'submitted');
    assert.equal(observed.body.registered, false);
    assert.equal(observed.body.onChain, null);
  }
  const txUrl = `/cardano/tx/${registryTxHash}`;
  assert.equal((await httpJson(baseUrl, txUrl)).body.confirmed, false);
  confirmed = true;
  const installed = await httpJson(baseUrl, registryPath);
  assert.equal(installed.body.state, 'confirmed');
  assert.equal(installed.body.registered, true);
  assert.equal((installed.body.onChain as { lovelace: string }).lovelace, '3400000');
  assert.equal((await httpJson(baseUrl, txUrl)).body.confirmations, 3);

  // Query live wallet tickets & resale listings
  const ticketsRes = await httpJson(baseUrl, `/cardano/tickets?walletAddress=${encodeURIComponent(walletBech32)}`);
  assert.equal(ticketsRes.status, 200);
  const tickets = ticketsRes.body.tickets as Array<{ assetId: string; refUtxoLovelace: string; ticket: { extra: { status: string } } }>;
  assert.equal(tickets.length, 2); // 1 held (222) active + 1 escrow listed belonging to holderPkh

  assert.equal(tickets.find(t => t.assetId === listedSuffix)?.refUtxoLovelace, '2700000');
  assert.equal(tickets.find(t => t.assetId === assetSuffix)?.refUtxoLovelace, '2000000');
  const resalesRes = await httpJson(baseUrl, `/cardano/resales?eventId=${activeEventId}`);
  assert.equal(resalesRes.status, 200);
  assert.equal((resalesRes.body.listings as unknown[]).length, 1);

  db.prepare(`
    INSERT INTO cardano_gate_redemptions
      (asset_id, event_id, tier_id, gate, holder_pkh, checked_in_at, redeem_state, redeem_tx_hash)
    VALUES (?, ?, ?, ?, ?, ?, 'submitted', ?)
  `).run(assetSuffix, activeEventId, activeTierId, 'north', holderPkh, currentTime, redeemTxHash);
  const result = await httpJson(baseUrl, '/gate/scan', {
    method: 'POST', cookie: host.cookie, csrf: host.csrf,
    body: legacyQr(activeEventId, listedSuffix, currentTime),
  });
  assert.equal(result.status, 410);
  assert.equal((result.body.error as { code: string }).code, 'GATE_LEGACY_DISABLED');
  const scans = await httpJson(baseUrl, `/gate/scans?eventId=${activeEventId}`, { cookie: host.cookie });
  assert.equal(scans.status, 200);
  assert.deepEqual((scans.body.scans as Array<{ redeemState: string; redeemTxHash: string }>)
    .map(({ redeemState, redeemTxHash }) => ({ redeemState, redeemTxHash })), [{ redeemState: 'submitted', redeemTxHash }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM gate_redemptions').get()?.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cardano_gate_redemptions').get()?.n, 1);
});
