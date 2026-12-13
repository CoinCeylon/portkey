import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { pubKeyAddress, serializeAddressObj, serializeData } from '@meshsdk/core';
import { blake2b } from '@noble/hashes/blake2.js';
import { CIP68_REF_PREFIX, CIP68_USER_PREFIX } from '../../../packages/sdk/cardano/blueprint.ts';
import { deriveRegistryBeaconName, encodeEventRegistryDatum, encodeTicketRefDatum } from '../../../packages/sdk/cardano/datum.ts';
import { signGateQr } from '../../../packages/sdk/gate-qr.ts';
import type { TicketRefData } from '../../../packages/shared-types/cardano.ts';
import type { GateSessionInfo } from '../../../packages/shared-types/gate-session.ts';
import type { CardanoWalletChallenge } from '../../../packages/shared-types/wallet-signature.ts';
import vector from '../../../tests/gate-qr-v1.fixture.json' with { type: 'json' };
import { createBlockfrostEvidence, type CardanoAssetOutput } from '../src/cardano/blockfrost-evidence.ts';
import { BLOCKFROST_PREPROD_URL, CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript, loadCardanoConfig } from '../src/cardano/config.ts';
import { createCardanoTicketOwnershipProvider } from '../src/cardano/ownership-provider.ts';
import { expectedRegistry } from '../src/cardano/registry-config.ts';
import type { TicketOwnershipProvider } from '../src/ticket-ownership.ts';
import { eventTime, privateKey } from './support/gate-qr-fixture.ts';
import { purchaseFixture } from './support/purchase-fixture.ts';
import { syntheticWallet } from './support/wallet-proof-fixture.ts';

const projectId = 'preprod' + 'n'.repeat(32);
const organizer = '9f'.repeat(28);
const suffix = '1b'.repeat(28);
const holder = syntheticWallet('CIP68 current holder');
const transferee = syntheticWallet('CIP68 direct transferee');
const addressOf = (pkh: string) => serializeAddressObj(pubKeyAddress(pkh), 0);
const inclusion = { height: 295, hash: '64'.repeat(32), time: eventTime / 1000 - 75 };
const stableTip = { height: 300, hash: 'f1'.repeat(32), time: eventTime / 1000 - 5 };
const notFound = () => Response.json({ status_code: 404, error: 'Not Found', message: 'The requested component has not been found.' }, { status: 404 });

async function fixture(t: TestContext) {
  const script = derivePortkeyScript(organizer, CARDANO_PREPROD_GENESIS_HASH);
  const config = loadCardanoConfig({
    BLOCKFROST_PROJECT_ID: projectId, CARDANO_RELAYER_PKH: organizer, CARDANO_SCRIPT_ADDRESS: script.scriptAddress,
    PORTKEY_RELAY_DESTINATION_POLICY_ID: script.policyId,
  });
  const route = { destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH, policyId: script.policyId };
  const ticket = { ...route, assetNameHex: CIP68_USER_PREFIX + suffix };
  const userUnit = script.policyId + ticket.assetNameHex;
  const refUnit = script.policyId + CIP68_REF_PREFIX + suffix;
  const now = () => eventTime;
  const state = {
    calls: [] as string[], magic: 1, tip: stableTip, tipSequence: [] as typeof stableTip[],
    assets: new Map<string, CardanoAssetOutput[]>(), block: inclusion,
    response: undefined as ((path: string, signal: AbortSignal) => Promise<Response | undefined>) | undefined,
  };
  const evidence = createBlockfrostEvidence(projectId, async (input, init) => {
    const url = String(input);
    assert.ok(url.startsWith(BLOCKFROST_PREPROD_URL + '/'));
    assert.equal(new Headers(init?.headers).get('project_id'), projectId);
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    const signal = init?.signal;
    assert.ok(signal instanceof AbortSignal);
    signal.throwIfAborted();
    const path = url.slice(BLOCKFROST_PREPROD_URL.length + 1);
    state.calls.push(path);
    const override = await state.response?.(path, signal);
    if (override) return override;
    if (path === 'genesis') return Response.json({ network_magic: state.magic });
    if (path === 'blocks/latest') return Response.json(state.tipSequence.shift() ?? state.tip);
    if (path === 'blocks/295') return Response.json(state.block);
    const asset = /^assets\/([0-9a-f]+)\/utxos\?count=2&page=1$/.exec(path)?.[1];
    if (asset) return state.assets.has(asset) ? Response.json(state.assets.get(asset)) : notFound();
    throw new Error('Unexpected fixture query');
  });

  let ownershipProvider: TicketOwnershipProvider | undefined;
  const app = await purchaseFixture({
    now, purchases: () => ({}),
    gateSessions(db) {
      ownershipProvider = createCardanoTicketOwnershipProvider(db, config, {}, evidence, now);
      return { route, ownershipProvider };
    },
  });
  t.after(() => app.close());
  const owner = await app.signIn('ticket-owner@example.test');
  const attendee = await app.signIn('ticket-attendee@example.test');
  const event = await app.createEvent(owner);
  app.db.prepare('UPDATE ticket_tiers SET student_only = 0 WHERE event_id = ?').run(event.id);
  const tierId = event.tiers[1].id;
  const registryUnit = route.policyId + deriveRegistryBeaconName((data) => blake2b(data, { dkLen: 32 }), event.id);
  app.db.prepare('INSERT INTO event_cardano_registries VALUES (?, ?, ?, ?, ?, ?)')
    .run(event.id, route.policyId, script.scriptAddress, organizer, '11'.repeat(32), now());
  const registry = expectedRegistry(app.db, config, {}, event.id, organizer);

  function output(unit: string, address: string, datum: string | null, index: number): CardanoAssetOutput {
    return {
      address, tx_hash: '11'.repeat(32), output_index: index,
      amount: [{ unit: 'lovelace', quantity: '2000000' }, { unit, quantity: '1' }],
      block: inclusion.hash, block_height: inclusion.height, block_time: inclusion.time, inline_datum: datum,
    };
  }
  const userOutput = output(userUnit, addressOf(holder.paymentKeyHash), null, 1);
  const ticketRef: TicketRefData = {
    name: 'Synthetic CIP-68 ticket', version: 1, extra: {
      eventId: event.id, tierId, faceValueLovelace: registry.tiers[1].priceLovelace, maxResaleBps: registry.maxResaleBps,
      royaltyBps: registry.royaltyBps, organizerPkh: organizer, authorizedHolderPkh: holder.paymentKeyHash, studentOnly: false, status: 'active',
    },
  };
  function setReference(datum = ticketRef, address = script.scriptAddress) {
    const reference = output(refUnit, address, serializeData(encodeTicketRefDatum(datum), 'JSON'), 2);
    state.assets.set(refUnit, [reference]);
    return reference;
  }
  setReference();
  state.assets.set(userUnit, [userOutput]);
  state.assets.set(registryUnit, [output(registryUnit, script.scriptAddress, serializeData(encodeEventRegistryDatum(registry), 'JSON'), 0)]);
  assert.ok(ownershipProvider);
  const provider = ownershipProvider;
  return {
    app, owner, attendee, ticket, event, tierId, userUnit, refUnit, registryUnit, state, userOutput, ticketRef, setReference,
    script, base: `/events/${event.id}`,
    read: (selected = ticket, signal = new AbortController().signal) => provider.readTicket(selected, signal),
  };
}

test('Blockfrost evidence binds both exact assets, current owner, registered tier and canonical tip', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.read(), {
    state: 'found', ticket: f.ticket, eventId: f.event.id, tierId: f.tierId,
    ownerPaymentKeyHash: holder.paymentKeyHash, status: 'admissible',
    observation: { blockHeight: stableTip.height, blockHash: stableTip.hash, observedAtUnixMs: eventTime },
  });
  assert.equal(f.state.calls[0], 'genesis');
  assert.equal(f.state.calls.filter((path) => path === 'blocks/latest').length, 2);
  assert.ok(f.state.calls.includes(`assets/${f.userUnit}/utxos?count=2&page=1`));
  assert.ok(f.state.calls.includes(`assets/${f.refUnit}/utxos?count=2&page=1`));
  assert.ok(f.state.calls.includes(`assets/${f.registryUnit}/utxos?count=2&page=1`));
});

test('wrong genesis, policy, admission prefix or asset length are rejected before a network read', async (t) => {
  const f = await fixture(t);
  for (const change of [
    { destinationGenesisHash: '33'.repeat(32) }, { policyId: '77'.repeat(28) },
    { assetNameHex: CIP68_REF_PREFIX + suffix }, { assetNameHex: suffix }, { assetNameHex: f.ticket.assetNameHex + '00' },
  ]) assert.deepEqual(await f.read({ ...f.ticket, ...change }), { state: 'unavailable' });
  assert.deepEqual(f.state.calls, []);
});

test('absent user or reference outputs are unknown while quantities and ambiguous outputs fail closed', async (t) => {
  const f = await fixture(t);
  for (const unit of [f.userUnit, f.refUnit]) {
    const correct = f.state.assets.get(unit)!;
    f.state.assets.delete(unit);
    assert.equal((await f.read()).state, 'unknown');
    f.state.assets.set(unit, [correct[0], { ...correct[0], output_index: 9 }]);
    assert.deepEqual(await f.read(), { state: 'unavailable' });
    f.state.assets.set(unit, [{ ...correct[0], amount: [{ unit, quantity: '2' }] }]);
    assert.deepEqual(await f.read(), { state: 'unavailable' });
    f.state.assets.set(unit, correct);
  }
  f.state.assets.delete(f.refUnit);
  f.state.block = { ...inclusion, hash: 'aa'.repeat(32) };
  assert.deepEqual(await f.read(), { state: 'unavailable' });
});

test('script location, supported datum version and registered event, tier and immutable ticket fields are required', async (t) => {
  const f = await fixture(t);
  f.setReference(f.ticketRef, addressOf(holder.paymentKeyHash));
  assert.deepEqual(await f.read(), { state: 'unavailable' });
  const ref = f.setReference();
  f.state.assets.set(f.refUnit, [{ ...ref, inline_datum: '8100' }]);
  assert.deepEqual(await f.read(), { state: 'unavailable' });
  f.setReference({ ...f.ticketRef, version: 2 });
  assert.deepEqual(await f.read(), { state: 'unavailable' });
  for (const extra of [
    { eventId: '6ef6d080-4337-460a-a6ab-77662eb74d39' }, { tierId: '75c350b3-af28-442d-a03b-59d584aee31d' },
    { studentOnly: true }, { faceValueLovelace: 300 },
  ]) {
    f.setReference({ ...f.ticketRef, extra: { ...f.ticketRef.extra, ...extra } });
    assert.deepEqual(await f.read(), { state: 'unavailable' });
  }
});

test('a direct user-token transfer fails admission for the old and new wallet', async (t) => {
  const f = await fixture(t);
  f.state.assets.set(f.userUnit, [{ ...f.userOutput, address: addressOf(transferee.paymentKeyHash) }]);
  const assessed = await f.read();
  assert.ok(assessed.state === 'found');
  assert.equal(assessed.status, 'ineligible');
  assert.equal(assessed.ownerPaymentKeyHash, transferee.paymentKeyHash);
  for (const wallet of [holder, transferee]) {
    const reply = await f.app.request('POST', f.base + '/gate-sessions/challenge', f.attendee, {
      policyId: f.ticket.policyId, assetNameHex: f.ticket.assetNameHex, addressHex: wallet.addressHex,
      temporaryPublicKey: vector.temporaryPublicKeyHex,
    });
    assert.equal(reply.status, 409);
    assert.equal(reply.data.error?.code, 'GATE_TICKET_INELIGIBLE');
  }
});

test('listed escrow, redeemed reference data and legacy records remain outside admission', async (t) => {
  const f = await fixture(t);
  const listed = f.setReference({ ...f.ticketRef, extra: { ...f.ticketRef.extra, status: 'listed', askPriceLovelace: 21 } });
  const escrow = { ...listed, amount: [...listed.amount, { unit: f.userUnit, quantity: '1' }] };
  f.state.assets.set(f.userUnit, [escrow]);
  f.state.assets.set(f.refUnit, [escrow]);
  const locked = await f.read();
  assert.ok(locked.state === 'found');
  assert.equal(locked.status, 'resale_locked');
  assert.equal(locked.ownerPaymentKeyHash, null);
  f.setReference();
  f.state.assets.set(f.userUnit, [f.userOutput]);
  f.app.db.prepare(`INSERT INTO cardano_gate_redemptions (asset_id, event_id, holder_pkh, checked_in_at, redeem_state)
    VALUES (?, ?, ?, ?, 'submitted')`).run(suffix, f.event.id, holder.paymentKeyHash, eventTime);
  assert.deepEqual(await f.read(), { state: 'unavailable' });
  f.setReference({ ...f.ticketRef, extra: { ...f.ticketRef.extra, status: 'redeemed' } });
  const redeemed = await f.read();
  assert.ok(redeemed.state === 'found');
  assert.equal(redeemed.status, 'redeemed');
});

test('wrong network, old tip, inconsistent output chain and continuously changing tips fail closed', async (t) => {
  const f = await fixture(t);
  f.state.magic = 2;
  assert.deepEqual(await f.read(), { state: 'unavailable' });
  assert.deepEqual(f.state.calls, ['genesis']);
  f.state.magic = 1;
  f.state.tip = { ...stableTip, time: eventTime / 1000 - 121 };
  assert.deepEqual(await f.read(), { state: 'unavailable' });
  f.state.tip = stableTip;
  f.state.block = { ...inclusion, hash: 'ac'.repeat(32) };
  assert.deepEqual(await f.read(), { state: 'unavailable' });
  f.state.block = inclusion;
  const next = { ...stableTip, height: 301, hash: 'ed'.repeat(32) };
  const latest = { ...next, height: 302, hash: '66'.repeat(32) };
  f.state.tipSequence = [stableTip, next, next, latest];
  assert.deepEqual(await f.read(), { state: 'unavailable' });
  f.state.tipSequence = [stableTip, next, next, next];
  const retried = await f.read();
  assert.ok(retried.state === 'found');
  assert.equal(retried.observation.blockHash, next.hash);
});

test('429, 5xx, malformed evidence, incomplete result and aborted fetches are unavailable', async (t) => {
  const f = await fixture(t);
  for (const [body, status] of [
    [[], 429], [[], 500], [{ error: 'Not Found' }, 404], [[{ output_index: 0 }], 200],
    [[f.userOutput, f.userOutput, f.userOutput], 200],
  ] as const) {
    f.state.response = async (path) => path.startsWith(`assets/${f.userUnit}`) ? Response.json(body, { status }) : undefined;
    assert.deepEqual(await f.read(), { state: 'unavailable' });
  }
  let cancelled = false;
  f.state.response = async (path, signal) => path.startsWith(`assets/${f.userUnit}`)
    ? new Promise((_resolve, reject) => signal.addEventListener('abort', () => { cancelled = true; reject(signal.reason); }, { once: true }))
    : undefined;
  const signal = new AbortController();
  const timer = setTimeout(() => signal.abort(), 25);
  assert.deepEqual(await f.read(f.ticket, signal.signal), { state: 'unavailable' });
  clearTimeout(timer);
  assert.ok(cancelled);
});

test('ownership reads time out even when the caller has no deadline', { timeout: 5_000 }, async (t) => {
  const f = await fixture(t);
  let failure: unknown;
  f.state.response = async (path, signal) => {
    if (!path.startsWith(`assets/${f.userUnit}`)) return;
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { failure = signal.reason; reject(failure); }, { once: true });
    });
  };
  const keepAlive = setTimeout(() => {}, 4_500);
  try {
    assert.deepEqual(await f.read(), { state: 'unavailable' });
    assert.ok(failure instanceof DOMException);
    assert.equal(failure.name, 'TimeoutError');
  } finally {
    clearTimeout(keepAlive);
  }
});

test('existing HTTP wallet challenge, signed QR and atomic reservation use authoritative ownership without final admission', async (t) => {
  const f = await fixture(t);
  const issued = await f.app.request<CardanoWalletChallenge>('POST', f.base + '/gate-sessions/challenge', f.attendee, {
    policyId: f.ticket.policyId, assetNameHex: f.ticket.assetNameHex, addressHex: holder.addressHex,
    temporaryPublicKey: vector.temporaryPublicKeyHex,
  });
  assert.equal(issued.status, 200);
  const activated = await f.app.request<GateSessionInfo>('POST', f.base + '/gate-sessions', f.attendee, holder.signChallenge(issued.data));
  assert.equal(activated.status, 201);
  const rendered = await signGateQr(activated.data, privateKey, () => eventTime);
  assert.ok(rendered);
  const body = { qr: rendered.qr };
  assert.equal((await f.app.request('POST', f.base + '/gate-qr/validate', f.owner, body)).data.state, 'verified_not_admitted');
  const reserved = await f.app.request('POST', f.base + '/check-ins', f.owner, body);
  assert.equal(reserved.status, 202);
  assert.equal(reserved.data.state, 'pending_redemption');
  assert.equal((await f.app.request('POST', f.base + '/check-ins', f.owner, body)).status, 409);
  assert.equal(await f.app.gateRedemption.processOne(), false);
  assert.equal(f.app.db.prepare('SELECT COUNT(*) AS n FROM gate_redemptions').get()?.n, 0);
});
