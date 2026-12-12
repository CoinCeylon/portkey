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
  encodeEventRegistryDatum,
  encodeOutputReferencePlutusCbor,
  encodeTicketRefDatum,
  type PlutusDataJson,
} from '../../../packages/sdk/cardano/datum.ts';
import { createApp } from '../src/app.ts';
import { CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript, loadCardanoConfig } from '../src/cardano/config.ts';
import { encodeGateDelegationPayload } from '../src/cardano/gate.ts';
import type { CardanoChainClient } from '../src/cardano/queries.ts';
import { createSerialQueue } from '../src/cardano/relayer.ts';
import type { CardanoServiceOptions } from '../src/cardano/routes.ts';
import { openDatabase } from '../src/db.ts';
import type { Mailer } from '../src/mail.ts';

const origin = 'http://localhost:3000';
const blake2b256 = (data: Uint8Array) => blake2b(data, { dkLen: 32 });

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

test('Cardano endpoints + CIP-8/Ed25519 gate scan lock, reject duplicates/expired QRs, and confirm async Preprod redeem', async (t: TestContext) => {
  const db = openDatabase(':memory:');
  const otps = new Map<string, string>();
  const mail: Mailer = {
    async sendOtp(address, code) {
      otps.set(address, code);
    },
    async sendInvitation() {},
  };

  let currentTime = Date.UTC(2026, 11, 12, 12, 0, 0);
  const relayerPkh = '11'.repeat(28);
  const derived = derivePortkeyScript(relayerPkh, CARDANO_PREPROD_GENESIS_HASH);

  // Build buyer CIP-8 signing identity + Preprod enterprise address
  const walletKp = generateKeyPairSync('ed25519');
  const walletPubRaw = Uint8Array.from(Buffer.from(walletKp.publicKey.export({ format: 'jwk' }).x!, 'base64url'));
  const holderPkh = Buffer.from(blake2b(walletPubRaw, { dkLen: 28 })).toString('hex');
  const walletAddressHex = `60${holderPkh}`;
  const walletBech32 = serializeAddressObj(pubKeyAddress(holderPkh), 0);

  const assetSuffix = 'aa'.repeat(28);
  const listedSuffix = 'bb'.repeat(28);
  let activeEventId = '';
  let activeTierId = '';

  const confirmedTxs = new Set<string>();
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
              { unit: 'lovelace', quantity: '2000000' },
              { unit: `${derived.policyId}${CIP68_REF_PREFIX}${listedSuffix}`, quantity: '1' },
              { unit: `${derived.policyId}${CIP68_USER_PREFIX}${listedSuffix}`, quantity: '1' },
            ],
            plutusData: listedCbor,
          },
        },
      ];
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
    async fetchTxInfo(hash) {
      return { confirmed: confirmedTxs.has(hash), blockHeight: 12345 };
    },
    async submitTx() {
      return '78'.repeat(32);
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
    mintRegistry: async () => ({
      txHash: '88'.repeat(32),
      beaconUnit: `${derived.policyId}72656731${'00'.repeat(28)}`,
    }),
    redeemTicket: async () => {
      confirmedTxs.add(redeemTxHash);
      return { txHash: redeemTxHash };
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
      tiers: [{ name: 'Student GA', priceLovelace: 7_500_000, supply: 100, studentOnly: true }],
    },
  });
  assert.equal(createEv.status, 201);
  const createdEvent = createEv.body as unknown as { id: string; tiers: Array<{ id: string }> };
  activeEventId = createdEvent.id;
  activeTierId = createdEvent.tiers[0]!.id;

  const regRes = await httpJson(baseUrl, `/cardano/events/${activeEventId}/registry`, {
    method: 'POST',
    cookie: host.cookie,
    csrf: host.csrf,
    body: { organizerPkh: relayerPkh },
  });
  assert.equal(regRes.status, 201);
  assert.equal(regRes.body.txHash, '88'.repeat(32));

  // Query live wallet tickets & resale listings
  const ticketsRes = await httpJson(baseUrl, `/cardano/tickets?walletAddress=${encodeURIComponent(walletBech32)}`);
  assert.equal(ticketsRes.status, 200);
  const tickets = ticketsRes.body.tickets as Array<{ assetId: string; ticket: { extra: { status: string } } }>;
  assert.equal(tickets.length, 2); // 1 held (222) active + 1 escrow listed belonging to holderPkh

  const resalesRes = await httpJson(baseUrl, `/cardano/resales?eventId=${activeEventId}`);
  assert.equal(resalesRes.status, 200);
  assert.equal((resalesRes.body.listings as unknown[]).length, 1);

  // Build ephemeral Ed25519 key + CIP-8 delegation for Gate QR
  const gateKp = generateKeyPairSync('ed25519');
  const gatePubHex = Buffer.from(gateKp.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('hex');
  const validUntil = currentTime + 15 * 60_000;
  const delegationMeta = {
    domain: 'portkey:gate-session:v1' as const,
    assetId: assetSuffix,
    eventId: activeEventId,
    gatePubKey: gatePubHex,
    validUntil,
    walletAddressHex,
  };
  const delegationSigs = signCip8Delegation(walletKp, walletAddressHex, encodeGateDelegationPayload(delegationMeta));
  const qrSig = Buffer.from(sign(null, Buffer.from(`${assetSuffix}|${currentTime}`), gateKp.privateKey)).toString('hex');

  // 1. Valid scan
  const scanOk = await httpJson(baseUrl, '/gate/scan', {
    method: 'POST',
    cookie: host.cookie,
    csrf: host.csrf,
    body: {
      v: 1,
      assetId: assetSuffix,
      eventId: activeEventId,
      ts: currentTime,
      sig: qrSig,
      delegation: { ...delegationMeta, ...delegationSigs },
      gate: 'Gate A',
    },
  });
  assert.equal(scanOk.status, 200);
  assert.equal(scanOk.body.verdict, 'valid', JSON.stringify(scanOk.body));

  // Wait for queued background redeem to run
  await queue.enqueue(async () => undefined);
  const scansList = await httpJson(baseUrl, `/gate/scans?eventId=${activeEventId}`, { cookie: host.cookie });
  assert.equal(scansList.status, 200);
  const firstScan = (scansList.body.scans as Array<{ redeemState: string; redeemTxHash: string }>)[0]!;
  assert.equal(firstScan.redeemState, 'confirmed');
  assert.equal(firstScan.redeemTxHash, redeemTxHash);

  // 2. Duplicate scan blocked
  const scanDup = await httpJson(baseUrl, '/gate/scan', {
    method: 'POST',
    cookie: host.cookie,
    csrf: host.csrf,
    body: {
      v: 1,
      assetId: assetSuffix,
      eventId: activeEventId,
      ts: currentTime,
      sig: qrSig,
      delegation: { ...delegationMeta, ...delegationSigs },
    },
  });
  assert.equal(scanDup.status, 200);
  assert.equal(scanDup.body.verdict, 'used');
  assert.equal(scanDup.body.code, 'ALREADY_USED');

  // 3. Expired QR (>30s) blocked
  const staleTs = currentTime - 31_000;
  const staleSig = Buffer.from(sign(null, Buffer.from(`${assetSuffix}|${staleTs}`), gateKp.privateKey)).toString('hex');
  const scanExpired = await httpJson(baseUrl, '/gate/scan', {
    method: 'POST',
    cookie: host.cookie,
    csrf: host.csrf,
    body: {
      v: 1,
      assetId: assetSuffix,
      eventId: activeEventId,
      ts: staleTs,
      sig: staleSig,
      delegation: { ...delegationMeta, ...delegationSigs },
    },
  });
  assert.equal(scanExpired.status, 200);
  assert.equal(scanExpired.body.verdict, 'expired');
  assert.equal(scanExpired.body.code, 'QR_EXPIRED');

  // 4. Listed resale ticket blocked at gate
  const listedDelegMeta = {
    domain: 'portkey:gate-session:v1' as const,
    assetId: listedSuffix,
    eventId: activeEventId,
    gatePubKey: gatePubHex,
    validUntil,
    walletAddressHex,
  };
  const listedSigs = signCip8Delegation(walletKp, walletAddressHex, encodeGateDelegationPayload(listedDelegMeta));
  const listedQrSig = Buffer.from(sign(null, Buffer.from(`${listedSuffix}|${currentTime}`), gateKp.privateKey)).toString('hex');
  const scanListed = await httpJson(baseUrl, '/gate/scan', {
    method: 'POST',
    cookie: host.cookie,
    csrf: host.csrf,
    body: {
      v: 1,
      assetId: listedSuffix,
      eventId: activeEventId,
      ts: currentTime,
      sig: listedQrSig,
      delegation: { ...listedDelegMeta, ...listedSigs },
    },
  });
  assert.equal(scanListed.status, 200);
  assert.equal(scanListed.body.verdict, 'invalid');
  assert.equal(scanListed.body.code, 'TICKET_LISTED_FOR_RESALE');
});
