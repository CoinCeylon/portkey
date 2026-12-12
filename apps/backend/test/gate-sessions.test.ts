import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { CardanoTicketIdentity, GateSessionInfo } from '../../../packages/shared-types/gate-session.ts';
import type { CardanoWalletChallenge } from '../../../packages/shared-types/wallet-signature.ts';
import { hashToken } from '../src/auth.ts';
import { openDatabase, transaction } from '../src/db.ts';
import { createGateSessions } from '../src/gate-sessions.ts';
import type { TicketOwnershipObservation, TicketOwnershipProvider, TicketRoute } from '../src/ticket-ownership.ts';
import { createWalletChallenges } from '../src/wallet-challenges.ts';
import { origin, purchaseFixture } from './support/purchase-fixture.ts';
import { syntheticWallet } from './support/wallet-proof-fixture.ts';

const ticketRoute: TicketRoute = { destinationGenesisHash: 'a1'.repeat(32), policyId: 'b2'.repeat(28) };
const assetNameHex = '00415aff00';
const holder = syntheticWallet('B7.1c ticket holder');
const transferee = syntheticWallet('B7.1c ticket transferee');
const temporaryPublicKey = syntheticWallet('B7.1c temporary key').publicKeyHex;
const eventTime = Date.parse('2027-01-02T10:05:00Z');
type Found = Extract<TicketOwnershipObservation, { state: 'found' }>;

async function fixture(t: TestContext, { file = false, enabled = true } = {}) {
  const directory = file ? await mkdtemp(join(tmpdir(), 'portkey-b71c-')) : undefined;
  const state = { time: eventTime, reads: 0, blockHeight: 100, blockHash: 'ae'.repeat(32),
    override: undefined as TicketOwnershipProvider['readTicket'] | undefined };
  let authoritative: Omit<Found, 'observation'>;
  const ticket = { ...ticketRoute, assetNameHex };

  function read(ticketId: Readonly<CardanoTicketIdentity>): TicketOwnershipObservation {
    const observation = { blockHeight: state.blockHeight, blockHash: state.blockHash, observedAtUnixMs: state.time };
    if (ticketId.assetNameHex !== ticket.assetNameHex) return { state: 'unknown', ticket: { ...ticketId }, observation };
    return { ...authoritative, observation };
  }

  const provider: TicketOwnershipProvider = {
    async readTicket(ticketId, signal) {
      state.reads++;
      return state.override ? state.override(ticketId, signal) : read(ticketId);
    },
  };
  const options = { authKey: randomBytes(32), now: () => state.time, purchases: () => ({}),
    path: directory && join(directory, 'backend.sqlite') };
  const open = (route?: TicketRoute) => purchaseFixture({
    ...options, gateSessions: route ? { route, ownershipProvider: provider } : undefined,
  });
  let app = await open(enabled ? ticketRoute : undefined);
  t.after(async () => {
    try { await app.close(); } finally { if (directory) await rm(directory, { force: true, recursive: true }); }
  });
  const operator = await app.signIn('gate-organiser@example.test');
  const buyer = await app.signIn('gate-buyer@example.test');
  const event = await app.createEvent(operator, 'Gate test event');
  // General ticket in a draft event with neither student credentials nor purchase registration.
  const tierId = event.tiers[1].id;
  authoritative = { ticket, state: 'found', eventId: event.id, tierId, ownerPaymentKeyHash: holder.paymentKeyHash, status: 'admissible' };
  const base = `/events/${event.id}/gate-sessions`;
  const input = { policyId: ticket.policyId, assetNameHex, addressHex: holder.addressHex, temporaryPublicKey };
  return {
    get app() { return app; }, provider, options, state, read, ticket, input, operator, buyer, event, tierId, base,
    get authoritative() { return authoritative; },
    set authoritative(value) { authoritative = value; },
    async reopen(route = ticketRoute) {
      await app.close();
      app = await open(route);
    },
    async issue(session = buyer, overrides: Partial<typeof input> = {}) {
      const result = await app.request<CardanoWalletChallenge>('POST', `${base}/challenge`, session, { ...input, ...overrides });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      return result.data;
    },
    submit(challenge: CardanoWalletChallenge, session = buyer, wallet = holder) {
      return app.request<GateSessionInfo & { error?: { code: string } }>('POST', base, session, wallet.signChallenge(challenge));
    },
    count() { return app.db.prepare('SELECT COUNT(*) AS n FROM gate_sessions').get()?.n; },
    current() { return app.db.prepare('SELECT COUNT(*) AS n FROM gate_sessions WHERE revoked_at IS NULL').get()?.n; },
    consumed(challenge: CardanoWalletChallenge) {
      return app.db.prepare('SELECT consumed_at FROM wallet_challenges WHERE id = ?').get(challenge.challengeId)?.consumed_at;
    },
    active(id: string) { return createGateSessions(app.db, options.now, { route: ticketRoute, ownershipProvider: provider }).getActive(event.id, id); },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test('gate consent verifies a general ticket and binds the exact asset, event, tier, owner and temporary public key', async (t) => {
  const f = await fixture(t);
  const challenge = await f.issue();
  assert.equal(f.count(), 0);
  assert.equal(f.app.db.prepare('SELECT COUNT(*) AS n FROM student_credentials').get()?.n, 0);
  const bytes = Buffer.from(challenge.payloadHex, 'hex');
  assert.deepEqual(JSON.parse(bytes.toString()), {
    domain: 'portkey:wallet-challenge', version: 1, purpose: 'gate-session-activate', nonce: challenge.challengeId,
    createdAtUnixMs: f.state.time, expiresAtUnixMs: f.state.time + 300_000, addressHex: holder.addressHex,
    paymentKeyHash: holder.paymentKeyHash, destinationGenesisHash: ticketRoute.destinationGenesisHash,
    context: {
      eventId: f.event.id, tierId: f.tierId, policyId: ticketRoute.policyId, assetNameHex, temporaryPublicKey,
      blockHash: f.state.blockHash, blockHeight: f.state.blockHeight, predecessor: '',
    },
  });
  assert.ok(!bytes.includes(Buffer.from(f.buyer.cookie.split('=')[1])));
  const response = await f.submit(challenge);
  assert.equal(response.status, 201);
  assert.deepEqual(response.data, {
    state: 'active', gateSessionId: response.data.gateSessionId, ticket: f.ticket, eventId: f.event.id,
    tierId: f.tierId, temporaryPublicKey, createdAtUnixMs: eventTime, expiresAtUnixMs: eventTime + 900_000,
  });
  assert.match(response.data.gateSessionId, /^[0-9a-f]{64}$/);
  assert.equal(f.consumed(challenge), eventTime);
  assert.equal(f.count(), 1);
  assert.equal(f.state.reads, 2);
  const active = f.active(response.data.gateSessionId);
  assert.equal(active?.temporaryPublicKey, temporaryPublicKey);
  assert.equal(active?.ownerPaymentKeyHash, holder.paymentKeyHash);
  assert.deepEqual(active?.observation, { blockHeight: 100, blockHash: f.state.blockHash, observedAtUnixMs: eventTime });
  assert.deepEqual((await f.app.request('GET', `${f.base}/${response.data.gateSessionId}`, f.buyer)).data, response.data);
  assert.equal((await f.submit(challenge)).data.error?.code, 'WALLET_CHALLENGE_REPLAYED');
  assert.ok(!JSON.stringify(f.app.logs).includes(challenge.payloadHex));
  assert.ok(!JSON.stringify(f.app.logs).includes(holder.signChallenge(challenge).signature));
});

test('both gate writes fail closed without an ownership provider and ordinary login remains available', async (t) => {
  const f = await fixture(t, { enabled: false });
  assert.equal((await f.app.request('GET', '/auth/me', f.buyer)).status, 200);
  const challenge = await f.app.request('POST', `${f.base}/challenge`, f.buyer, f.input);
  assert.equal(challenge.status, 503);
  assert.equal(challenge.data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  const activation = await f.app.request('POST', f.base, f.buyer, { challengeId: '01'.repeat(32), signature: 'ab', key: 'cd' });
  assert.equal(activation.status, 503);
  assert.equal(activation.data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  assert.equal(f.count(), 0);
});

test('ownership lookup fails closed on timeout, unavailable, malformed, mismatched or stale observations', async (t) => {
  const f = await fixture(t);
  const request = () => f.app.request('POST', `${f.base}/challenge`, f.buyer, f.input);
  f.state.override = async () => ({ state: 'unavailable' });
  assert.equal((await request()).data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  f.state.override = async () => { throw new Error('Offline'); };
  assert.equal((await request()).data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  let aborted = false;
  f.state.override = async (_ticket, signal) => new Promise(() => {
    signal.addEventListener('abort', () => { aborted = true; }, { once: true });
  });
  const timedOut = await request();
  assert.equal(timedOut.status, 503);
  assert.equal(timedOut.data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  assert.ok(aborted);
  for (const overrides of [
    { observation: { blockHeight: -1, blockHash: f.state.blockHash, observedAtUnixMs: eventTime } },
    { ticket: { ...f.ticket, destinationGenesisHash: '11'.repeat(32) } },
    { ticket: { ...f.ticket, policyId: '22'.repeat(28) } },
    { ticket: { ...f.ticket, assetNameHex: '4142' } },
    { ownerPaymentKeyHash: 'malformed' },
  ]) {
    f.state.override = async () => ({ ...f.read(f.ticket), ...overrides }) as TicketOwnershipObservation;
    assert.equal((await request()).data.error?.code, 'GATE_OWNERSHIP_INVALID');
  }
  for (const observedAtUnixMs of [eventTime - 30_001, eventTime + 1]) {
    f.state.override = async () => ({
      ...f.authoritative, observation: { blockHeight: 100, blockHash: f.state.blockHash, observedAtUnixMs },
    });
    assert.equal((await request()).data.error?.code, 'GATE_OWNERSHIP_STALE');
  }
  assert.equal(f.app.db.prepare('SELECT COUNT(*) AS n FROM wallet_challenges').get()?.n, 0);
});

test('unknown, ineligible, redeemed, cancelled, resale-locked and non-key-owned tickets are rejected', async (t) => {
  const f = await fixture(t);
  const request = (asset = assetNameHex) =>
    f.app.request('POST', `${f.base}/challenge`, f.buyer, { ...f.input, assetNameHex: asset });
  const otherAsset = await request('0000415aff');
  assert.equal(otherAsset.status, 404);
  assert.equal(otherAsset.data.error?.code, 'GATE_TICKET_NOT_FOUND');
  // Use a challenge obtained while the ticket was still admissible to exercise rechecks too.
  const challenge = await f.issue();
  for (const status of ['ineligible', 'redeemed', 'cancelled', 'resale_locked'] as const) {
    f.authoritative = { ...f.authoritative, status };
    assert.equal((await request()).data.error?.code, 'GATE_TICKET_INELIGIBLE');
    assert.equal((await f.submit(challenge)).data.error?.code, 'GATE_TICKET_INELIGIBLE');
  }
  f.authoritative = { ...f.authoritative, status: 'admissible', ownerPaymentKeyHash: null };
  assert.equal((await f.submit(challenge)).data.error?.code, 'GATE_TICKET_INELIGIBLE');
  assert.equal(f.consumed(challenge), null);
  assert.equal(f.count(), 0);
});

test('wrong local event, authoritative tier, wallet address and policy cannot issue a challenge', async (t) => {
  const f = await fixture(t);
  const call = (input = f.input, id = f.event.id) => f.app.request('POST', `/events/${id}/gate-sessions/challenge`, f.buyer, input);
  assert.equal((await call({ ...f.input, policyId: 'b3'.repeat(28) })).data.error?.code, 'GATE_ROUTE_MISMATCH');
  assert.equal((await call(f.input, 'b6b425f1-1f2a-4472-82d7-85c46c006f12')).data.error?.code, 'EVENT_NOT_FOUND');
  assert.equal(f.state.reads, 0);
  assert.equal((await call({ ...f.input, addressHex: transferee.addressHex })).data.error?.code, 'WALLET_ADDRESS_MISMATCH');
  assert.equal((await call({ ...f.input, addressHex: `61${holder.paymentKeyHash}` })).data.error?.code, 'WALLET_ADDRESS_MISMATCH');
  const other = await f.app.createEvent(f.operator);
  assert.equal((await call(f.input, other.id)).data.error?.code, 'GATE_TICKET_SCOPE_MISMATCH');
  f.authoritative = { ...f.authoritative, tierId: other.tiers[1].id };
  assert.equal((await call()).data.error?.code, 'GATE_TICKET_SCOPE_MISMATCH');
  assert.equal(f.count(), 0);
});

test('activation re-reads owner, finalized point and tier, leaving a challenge unused after failures', async (t) => {
  const f = await fixture(t);
  const challenge = await f.issue();
  f.state.override = async () => ({ state: 'unavailable' });
  assert.equal((await f.submit(challenge)).data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  f.state.override = async () => ({ state: 'unknown', ticket: f.ticket,
    observation: { blockHeight: 100, blockHash: f.state.blockHash, observedAtUnixMs: f.state.time } });
  assert.equal((await f.submit(challenge)).data.error?.code, 'GATE_TICKET_NOT_FOUND');
  f.state.override = undefined;
  f.state.blockHeight--;
  assert.equal((await f.submit(challenge)).data.error?.code, 'GATE_OWNERSHIP_STALE');
  f.state.blockHeight++;
  f.state.blockHash = 'aa'.repeat(32);
  assert.equal((await f.submit(challenge)).data.error?.code, 'GATE_OWNERSHIP_STALE');
  f.state.blockHeight++;
  const original = f.authoritative;
  f.authoritative = { ...original, ownerPaymentKeyHash: transferee.paymentKeyHash };
  assert.equal((await f.submit(challenge)).data.error?.code, 'WALLET_ADDRESS_MISMATCH');
  f.authoritative = { ...original, tierId: f.event.tiers[0].id };
  assert.equal((await f.submit(challenge)).data.error?.code, 'GATE_TICKET_SCOPE_MISMATCH');
  f.authoritative = original;
  assert.equal(f.consumed(challenge), null);
  assert.equal(f.count(), 0);
  assert.equal((await f.submit(challenge)).status, 201);
});

test('gate request validation rejects cross-purpose, cross-event, cross-account and altered wallet proofs', async (t) => {
  const f = await fixture(t);
  const unrelated = await f.app.signIn('unrelated-gate@example.test');
  f.state.time += 60_000;
  const anotherLogin = await f.app.signIn('gate-buyer@example.test');
  const challenge = await f.issue();
  const proof = holder.signChallenge(challenge);
  assert.equal((await f.app.request('POST', f.base, undefined, proof)).status, 401);
  assert.equal((await f.app.request('POST', f.base, { ...f.buyer, csrf: '' }, proof)).data.error?.code, 'CSRF_INVALID');
  assert.equal((await f.app.request('POST', f.base, f.buyer, proof, 'https://origin.example')).data.error?.code, 'ORIGIN_FORBIDDEN');
  assert.equal((await f.submit(challenge, unrelated)).data.error?.code, 'WALLET_CHALLENGE_INVALID');
  assert.equal((await f.submit(challenge, anotherLogin)).data.error?.code, 'WALLET_CHALLENGE_INVALID');
  const other = await f.app.createEvent(f.operator);
  assert.equal((await f.app.request('POST', `/events/${other.id}/gate-sessions`, f.buyer, proof)).data.error?.code,
    'WALLET_CHALLENGE_INVALID');
  assert.equal((await f.app.request('POST', f.base, f.buyer, { ...proof, temporaryPublicKey: transferee.publicKeyHex })).status, 400);
  assert.equal((await f.app.request('POST', f.base, f.buyer, { ...proof, assetNameHex: '01' })).status, 400);
  const alteredKey = Buffer.from(challenge.payloadHex, 'hex').toString('utf8').replace(temporaryPublicKey, transferee.publicKeyHex);
  const altered = { ...challenge, payloadHex: Buffer.from(alteredKey).toString('hex') };
  assert.equal((await f.submit(altered)).data.error?.code, 'WALLET_PROOF_INVALID');
  const changedSignature = { ...proof, signature: proof.signature.slice(0, -2) + (proof.signature.endsWith('ff') ? '00' : 'ff') };
  assert.equal((await f.app.request('POST', f.base, f.buyer, changedSignature)).data.error?.code, 'WALLET_PROOF_INVALID');

  const tokenHash = hashToken(f.buyer.cookie.split('=')[1]);
  const identity = { tokenHash, id: String(f.app.db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(tokenHash)?.user_id) };
  const challenges = createWalletChallenges(f.app.db, f.options.now);
  const purchaseChallenge = transaction(f.app.db, () => challenges.issue(identity, {
    purpose: 'purchase-authorization', addressHex: holder.addressHex, paymentKeyHash: holder.paymentKeyHash,
    destinationGenesisHash: ticketRoute.destinationGenesisHash, context: { permitId: 'a5'.repeat(32) },
  }));
  assert.equal((await f.submit(purchaseChallenge)).data.error?.code, 'WALLET_CHALLENGE_INVALID');
  assert.equal(f.count(), 0);
  assert.equal(f.consumed(challenge), null);
  assert.equal((await f.submit(challenge)).status, 201);
});

test('invalid, noncanonical, low-order and wallet payment keys are rejected before ownership reads', async (t) => {
  const f = await fixture(t);
  const request = (overrides: Record<string, unknown>) =>
    f.app.request('POST', `${f.base}/challenge`, f.buyer, { ...f.input, ...overrides });
  for (const key of ['01' + '00'.repeat(31), '00'.repeat(32), 'ff'.repeat(32), holder.publicKeyHex]) {
    assert.equal((await request({ temporaryPublicKey: key })).data.error?.code, 'GATE_TEMPORARY_KEY_INVALID');
  }
  f.state.time += 60_000;
  for (const overrides of [{ temporaryPublicKey: '11'.repeat(33) }, { assetNameHex: 'ff'.repeat(33) },
    { assetNameHex: 'a' }, { policyId: 'zz'.repeat(28) }, { addressHex: 'ff'.repeat(600) },
    { destinationGenesisHash: 'aa'.repeat(32) }, { temporaryPrivateKey: 'aa'.repeat(32) }]) {
    assert.equal((await request(overrides)).data.error?.code, 'INVALID_REQUEST');
  }
  assert.equal((await request({ assetNameHex: 'ab'.repeat(20_000) })).status, 413);
  assert.equal((await f.app.request('POST', f.base, f.buyer,
    { challengeId: '22'.repeat(32), signature: 'aa'.repeat(5121), key: 'ab' })).status, 400);
  assert.equal(f.state.reads, 0);
  assert.equal(f.count(), 0);
});

test('gate activation rechecks challenge expiration, login expiry and logout after asynchronous reads', async (t) => {
  const f = await fixture(t);
  const first = await f.issue();
  f.state.time = first.expiresAtUnixMs;
  assert.equal((await f.submit(first)).data.error?.code, 'WALLET_CHALLENGE_EXPIRED');
  const second = await f.issue();
  f.state.override = async (ticket) => {
    f.state.time = second.expiresAtUnixMs;
    return f.read(ticket);
  };
  assert.equal((await f.submit(second)).data.error?.code, 'WALLET_CHALLENGE_EXPIRED');
  f.state.override = undefined;

  const third = await f.issue();
  const tokenHash = hashToken(f.buyer.cookie.split('=')[1]);
  const originalExpiry = Number(f.app.db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(tokenHash)?.expires_at);
  f.app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(f.state.time + 1, tokenHash);
  f.state.override = async (ticket) => {
    f.state.time++;
    return f.read(ticket);
  };
  assert.equal((await f.submit(third)).status, 401);
  assert.equal(f.consumed(third), null);
  f.app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(originalExpiry, tokenHash);
  f.state.override = async (ticket) => {
    assert.equal((await f.app.request('POST', '/auth/logout', f.buyer)).status, 204);
    return f.read(ticket);
  };
  assert.equal((await f.submit(third)).status, 401);
  assert.equal(f.consumed(third), undefined);
  assert.equal(f.count(), 0);
});

test('failed writes roll back consumption, replacement revocation and new gate session insertion', async (t) => {
  const f = await fixture(t);
  const old = (await f.submit(await f.issue())).data;
  const next = await f.issue();
  f.app.db.exec(`
    CREATE TRIGGER fail_gate_insert BEFORE INSERT ON gate_sessions
    BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END;
  `);
  assert.equal((await f.submit(next)).status, 500);
  assert.equal(f.consumed(next), null);
  assert.equal(f.current(), 1);
  assert.equal(f.count(), 1);
  assert.ok(f.active(old.gateSessionId));
  f.app.db.exec('DROP TRIGGER fail_gate_insert');
  const replacement = await f.submit(next);
  assert.equal(replacement.status, 201);
  assert.equal(f.consumed(next), f.state.time);
  assert.equal(f.count(), 2);
  assert.equal(f.current(), 1);
  assert.equal(f.active(old.gateSessionId), null);
  assert.ok(f.active(replacement.data.gateSessionId));
});

test('concurrent activations share one usable session and stale signed replacement consent rolls back', async (t) => {
  const f = await fixture(t);
  const challenge = await f.issue();
  const second = await f.issue();
  const entered = deferred();
  const release = deferred();
  let count = 0;
  f.state.override = async (ticket) => {
    if (++count === 3) entered.resolve();
    await release.promise;
    return f.read(ticket);
  };
  const one = f.submit(challenge);
  const two = f.submit(challenge);
  const three = f.submit(second);
  try {
    await Promise.race([
      entered.promise,
      ...[one, two, three].map(async (request) => assert.fail(`Activation returned early: ${(await request).status}`)),
    ]);
    assert.equal(f.count(), 0);
  } finally { release.resolve(); }

  const results = await Promise.all([one, two, three]);
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 409, 409]);
  assert.equal(f.current(), 1);
  assert.equal(f.count(), 1);
  if (results[2].status === 201) {
    assert.equal(f.consumed(challenge), null);
    assert.equal(results[0].data.error?.code, 'GATE_SESSION_CHANGED');
    assert.equal(results[1].data.error?.code, 'GATE_SESSION_CHANGED');
  } else {
    assert.equal(f.consumed(second), null);
    assert.ok(results.some((result) => result.data.error?.code === 'WALLET_CHALLENGE_REPLAYED'));
  }
});

test('management is login-scoped, while fresh wallet proof allows replacement by the current holder', async (t) => {
  const f = await fixture(t);
  const first = (await f.submit(await f.issue())).data;
  const firstPath = `${f.base}/${first.gateSessionId}`;
  const unrelated = await f.app.signIn('second-gate-account@example.test');
  f.state.time += 60_000;
  const secondLogin = await f.app.signIn('gate-buyer@example.test');
  for (const caller of [secondLogin, unrelated]) {
    assert.equal((await f.app.request('GET', firstPath, caller)).status, 404);
    assert.equal((await f.app.request('DELETE', firstPath, caller)).status, 404);
  }
  assert.equal((await f.app.request('DELETE', firstPath, { ...f.buyer, csrf: '' })).data.error?.code, 'CSRF_INVALID');
  const unrelatedProof = await f.issue(unrelated);
  assert.equal((await f.submit(unrelatedProof, unrelated)).data.error?.code, 'GATE_SESSION_ACCOUNT_MISMATCH');
  assert.equal(f.consumed(unrelatedProof), null);
  assert.ok(f.active(first.gateSessionId));

  const second = await f.submit(await f.issue(secondLogin), secondLogin);
  assert.equal(second.status, 201);
  assert.equal((await f.app.request<GateSessionInfo>('GET', firstPath, f.buyer)).data.state, 'revoked');
  assert.equal(f.active(first.gateSessionId), null);
  f.authoritative = { ...f.authoritative, ownerPaymentKeyHash: transferee.paymentKeyHash };
  const inconsistent = await f.app.request('POST', `${f.base}/challenge`, unrelated, { ...f.input, addressHex: transferee.addressHex });
  assert.equal(inconsistent.data.error?.code, 'GATE_OWNERSHIP_INVALID');
  f.state.blockHeight++;
  f.state.blockHash = 'ab'.repeat(32);
  const transferred = await f.issue(unrelated, { addressHex: transferee.addressHex });
  const afterTransfer = await f.submit(transferred, unrelated, transferee);
  assert.equal(afterTransfer.status, 201);
  assert.equal(f.active(second.data.gateSessionId), null);
  const currentPath = `${f.base}/${afterTransfer.data.gateSessionId}`;
  assert.equal((await f.app.request('DELETE', currentPath, unrelated)).status, 204);
  assert.equal((await f.app.request('DELETE', currentPath, unrelated)).status, 204);
  assert.equal((await f.app.request<GateSessionInfo>('GET', currentPath, unrelated)).data.state, 'revoked');
  assert.equal(f.active(afterTransfer.data.gateSessionId), null);
  assert.equal(f.current(), 0);
});

test('gate status and active-key lookup enforce expiry, login expiry and logout across restarts', async (t) => {
  const f = await fixture(t, { file: true });
  const challenge = await f.issue();
  await f.reopen();
  const first = (await f.submit(challenge)).data;
  await f.reopen();
  const path = `${f.base}/${first.gateSessionId}`;
  assert.deepEqual((await f.app.request('GET', path, f.buyer)).data, first);
  assert.ok(f.active(first.gateSessionId));
  f.state.time = first.expiresAtUnixMs;
  assert.equal((await f.app.request<GateSessionInfo>('GET', path, f.buyer)).data.state, 'expired');
  assert.equal(f.active(first.gateSessionId), null);

  const tokenHash = hashToken(f.buyer.cookie.split('=')[1]);
  f.app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(f.state.time + 100, tokenHash);
  const second = (await f.submit(await f.issue())).data;
  assert.equal(second.expiresAtUnixMs, f.state.time + 100);
  assert.equal(f.count(), 1);
  f.state.time += 100;
  assert.equal((await f.app.request('GET', `${f.base}/${second.gateSessionId}`, f.buyer)).status, 401);
  assert.equal(f.active(second.gateSessionId), null);
  f.state.time += 60_000;
  const freshLogin = await f.app.signIn('gate-buyer@example.test');
  const third = (await f.submit(await f.issue(freshLogin), freshLogin)).data;
  assert.equal((await f.app.request('POST', '/auth/logout', freshLogin)).status, 204);
  assert.equal(f.active(third.gateSessionId), null);
  assert.equal(f.count(), 0);
});

test('gate validity is capped by the event window and time changes revoke existing sessions', async (t) => {
  const f = await fixture(t);
  f.state.time = Date.parse('2027-01-02T09:59:59Z');
  const closed = await f.app.request('POST', `${f.base}/challenge`, f.buyer, f.input);
  assert.equal(closed.data.error?.code, 'GATE_ADMISSION_CLOSED');
  f.state.time = Date.parse('2027-01-02T11:59:50Z');
  const gate = (await f.submit(await f.issue())).data;
  assert.equal(gate.expiresAtUnixMs, Date.parse('2027-01-02T12:00:00Z'));
  const pending = await f.issue();
  f.state.override = async (ticket) => {
    assert.equal((await f.app.request('PATCH', `/events/${f.event.id}`, f.operator, { endsAt: '2027-01-02T11:59:45Z' })).status, 200);
    return f.read(ticket);
  };
  assert.equal((await f.submit(pending)).data.error?.code, 'GATE_ADMISSION_CLOSED');
  assert.equal(f.consumed(pending), null);
  assert.equal(f.active(gate.gateSessionId), null);
  assert.equal((await f.app.request('PATCH', `/events/${f.event.id}`, f.operator, { endsAt: '2027-01-02T12:00:00Z' })).status, 200);
  assert.equal((await f.app.request<GateSessionInfo>('GET', `${f.base}/${gate.gateSessionId}`, f.buyer)).data.state, 'revoked');
});

test('a changed configured route invalidates existing sessions and rejects old challenges before a chain read', async (t) => {
  const f = await fixture(t, { file: true });
  const first = (await f.submit(await f.issue())).data;
  const pending = await f.issue();
  const earlier = f.state.reads;
  const changed = { ...ticketRoute, destinationGenesisHash: 'ee'.repeat(32) };
  await f.reopen(changed);
  assert.equal((await f.submit(pending)).data.error?.code, 'GATE_ROUTE_MISMATCH');
  assert.equal(f.consumed(pending), null);
  assert.equal(f.state.reads, earlier);
  const current = await f.app.request<GateSessionInfo>('GET', `${f.base}/${first.gateSessionId}`, f.buyer);
  assert.equal(current.data.state, 'invalidated');
  assert.equal(createGateSessions(f.app.db, f.options.now, { route: changed, ownershipProvider: f.provider })
    .getActive(f.event.id, first.gateSessionId), null);
});

test('gate quotas apply before ownership work and use the connected IP', async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 10; i++) await f.issue();
  const request = () => f.app.request('POST', `${f.base}/challenge`, f.buyer, f.input);
  const response = await request();
  assert.equal(response.status, 429);
  assert.equal(response.data.error?.code, 'GATE_RATE_LIMITED');
  assert.ok(Number(response.headers.get('retry-after')) > 0);
  assert.equal(f.state.reads, 10);
  const proof = { challengeId: '88'.repeat(32), signature: '01', key: '01' };
  for (let i = 0; i < 12; i++) assert.equal((await f.app.request('POST', f.base, f.buyer, proof)).status, 403);
  assert.equal((await f.app.request('POST', f.base, f.buyer, proof)).status, 429);
  for (let i = 0; i < 30; i++) assert.equal((await f.app.request('GET', `${f.base}/${proof.challengeId}`, f.buyer)).status, 404);
  assert.equal((await f.app.request('GET', `${f.base}/${proof.challengeId}`, f.buyer)).status, 429);
  for (let i = 0; i < 10; i++) assert.equal((await f.app.request('DELETE', `${f.base}/${proof.challengeId}`, f.buyer)).status, 404);
  assert.equal((await f.app.request('DELETE', `${f.base}/${proof.challengeId}`, f.buyer)).status, 429);
  const other = await f.app.signIn('other-quotas@example.test');
  f.app.db.prepare("UPDATE rate_limits SET count = 120 WHERE bucket = 'gate-challenge-ip'").run();
  const spoofed = await f.app.request('POST', `${f.base}/challenge`, other, f.input, origin, { 'X-Forwarded-For': '203.0.113.13' });
  assert.equal(spoofed.status, 429);
  assert.equal(f.state.reads, 10);
  f.state.time += 60_000;
  await f.issue();
});

test('gate storage is capped and expired rows are pruned before a fresh activation', async (t) => {
  const f = await fixture(t);
  const first = (await f.submit(await f.issue())).data;
  f.app.db.prepare(`
    WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
    INSERT INTO gate_sessions (id, destination_genesis_hash, policy_id, asset_name_hex, event_id, tier_id,
      owner_payment_key_hash, temporary_public_key, session_hash, created_at, expires_at, revoked_at,
      ownership_block_height, ownership_block_hash, ownership_observed_at)
    SELECT printf('%064x', i), destination_genesis_hash, policy_id, asset_name_hex, event_id, tier_id,
      owner_payment_key_hash, temporary_public_key, session_hash, created_at, expires_at, created_at,
      ownership_block_height, ownership_block_hash, ownership_observed_at
    FROM n CROSS JOIN gate_sessions WHERE id = ?
  `).run(first.gateSessionId);
  const pending = await f.issue();
  assert.equal((await f.submit(pending)).data.error?.code, 'GATE_SESSION_CAPACITY');
  assert.equal(f.consumed(pending), null);
  assert.equal(f.count(), 10_000);
  f.state.time = first.expiresAtUnixMs;
  assert.equal((await f.submit(await f.issue())).status, 201);
  assert.equal(f.count(), 1);
});

test('the version 6 database upgrades with existing login and wallet challenges intact', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'portkey-b71c-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = join(dir, 'upgrade.sqlite');
  const prior = new DatabaseSync(filename);
  try {
    prior.exec('PRAGMA foreign_keys=ON; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT');
    const migrations = ['001_initial.sql', '002_indexes.sql', '003_student_credentials.sql', '004_purchase_relay.sql',
      '005_event_registration.sql', '006_wallet_challenges.sql'];
    for (const [index, name] of migrations.entries()) {
      prior.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
      prior.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(index + 1, name);
    }
    const userId = '44bab393-d16d-4443-bc67-2d28d87ea4c1';
    const tokenHash = '77'.repeat(32);
    prior.prepare('INSERT INTO users VALUES (?, ?, ?)').run(userId, 'migration@example.test', eventTime);
    prior.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(tokenHash, userId, eventTime + 900_000);
    const challenges = createWalletChallenges(prior, () => eventTime);
    const issued = transaction(prior, () => challenges.issue({ id: userId, tokenHash }, {
      purpose: 'purchase-authorization', addressHex: holder.addressHex, paymentKeyHash: holder.paymentKeyHash,
      destinationGenesisHash: ticketRoute.destinationGenesisHash, context: { permitId: '99'.repeat(32) },
    }));
    prior.close();
    const upgraded = openDatabase(filename);
    try {
      assert.equal(upgraded.prepare('SELECT name FROM schema_migrations WHERE version = 7').get()?.name, '007_gate_sessions.sql');
      assert.equal(upgraded.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(tokenHash)?.user_id, userId);
      const walletChallenges = createWalletChallenges(upgraded, () => eventTime);
      assert.equal(walletChallenges.verify({ id: userId, tokenHash }, 'purchase-authorization', issued.challengeId,
        holder.signChallenge(issued)).addressHex, holder.addressHex);
      assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM gate_sessions').get()?.n, 0);
      assert.deepEqual(upgraded.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { upgraded.close(); }
  } finally { if (prior.isOpen) prior.close(); }
});
