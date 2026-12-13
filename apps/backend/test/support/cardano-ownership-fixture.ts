import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pubKeyAddress, serializeAddressObj, serializeData } from '@meshsdk/core';
import { blake2b } from '@noble/hashes/blake2.js';
import { CIP68_REF_PREFIX, CIP68_USER_PREFIX } from '../../../../packages/sdk/cardano/blueprint.ts';
import { deriveRegistryBeaconName, encodeEventRegistryDatum, encodeTicketRefDatum } from '../../../../packages/sdk/cardano/datum.ts';
import type { TicketRefData } from '../../../../packages/shared-types/cardano.ts';
import type { CardanoTicketIdentity } from '../../../../packages/shared-types/gate-session.ts';
import { createBlockfrostEvidence, type CardanoAssetOutput } from '../../src/cardano/blockfrost-evidence.ts';
import { BLOCKFROST_PREPROD_URL, CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript, loadCardanoConfig } from '../../src/cardano/config.ts';
import { createCardanoTicketOwnershipProvider } from '../../src/cardano/ownership-provider.ts';
import { expectedRegistry } from '../../src/cardano/registry-config.ts';
import type { TicketOwnershipProvider } from '../../src/ticket-ownership.ts';
import { eventTime } from './gate-qr-fixture.ts';
import { purchaseFixture } from './purchase-fixture.ts';
import { syntheticWallet } from './wallet-proof-fixture.ts';

const projectId = 'preprod' + 'n'.repeat(32);
export const suffix = '1b'.repeat(28);
export const holder = syntheticWallet('CIP68 current holder');
export const transferee = syntheticWallet('CIP68 direct transferee');
export const addressOf = (pkh: string) => serializeAddressObj(pubKeyAddress(pkh), 0);
export const inclusion = { height: 295, hash: '64'.repeat(32), time: eventTime / 1000 - 75 };
export const stableTip = { height: 300, hash: 'f1'.repeat(32), time: eventTime / 1000 - 5 };
export const notFound = () => Response.json({ status_code: 404, error: 'Not Found', message: 'The requested component has not been found.' }, { status: 404 });

export async function cardanoOwnershipFixture(t: TestContext, { organizer = '9f'.repeat(28), persistent = false } = {}) {
  const directory = persistent ? await mkdtemp(join(tmpdir(), 'portkey-cardano-redemption-')) : undefined;
  const path = directory ? join(directory, 'backend.sqlite') : undefined;
  const script = derivePortkeyScript(organizer, CARDANO_PREPROD_GENESIS_HASH);
  const config = loadCardanoConfig({
    BLOCKFROST_PROJECT_ID: projectId, CARDANO_RELAYER_PKH: organizer, CARDANO_SCRIPT_ADDRESS: script.scriptAddress,
    PORTKEY_RELAY_DESTINATION_POLICY_ID: script.policyId,
  });
  const route = { destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH, policyId: script.policyId };
  const ticket = { ...route, assetNameHex: CIP68_USER_PREFIX + suffix };
  const userUnit = script.policyId + ticket.assetNameHex;
  const refUnit = script.policyId + CIP68_REF_PREFIX + suffix;
  const now = () => state.time;
  const state = {
    time: eventTime, calls: [] as string[], magic: 1, tip: stableTip, tipSequence: [] as typeof stableTip[],
    assets: new Map<string, CardanoAssetOutput[]>(), block: inclusion,
    response: undefined as ((path: string, signal: AbortSignal, init?: RequestInit) => Promise<Response | undefined>) | undefined,
  };
  const evidence = createBlockfrostEvidence(projectId, async (input, init) => {
    const url = String(input);
    assert.ok(url.startsWith(BLOCKFROST_PREPROD_URL + '/'));
    assert.equal(new Headers(init?.headers).get('project_id'), projectId);
    assert.equal(init?.redirect, 'error');
    if (init?.method !== 'POST') assert.equal(init?.cache, 'no-store');
    const signal = init?.signal;
    assert.ok(signal instanceof AbortSignal);
    signal.throwIfAborted();
    const path = url.slice(BLOCKFROST_PREPROD_URL.length + 1);
    state.calls.push(path);
    const override = await state.response?.(path, signal, init);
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
    path, now, purchases: () => ({}),
    gateSessions(db) {
      ownershipProvider = createCardanoTicketOwnershipProvider(db, config, {}, evidence, now);
      return { route, ownershipProvider };
    },
  });
  t.after(async () => {
    try { await app.close(); }
    finally { if (directory) await rm(directory, { recursive: true, force: true }); }
  });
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
    script, config, evidence, route, now, path, base: `/events/${event.id}`,
    read: (selected: CardanoTicketIdentity = ticket, signal = new AbortController().signal) => provider.readTicket(selected, signal),
  };
}
