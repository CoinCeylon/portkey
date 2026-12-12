import assert from 'node:assert/strict';
import { createHash, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { decodeGateQr, encodeGateQr, encodeGateQrSigningBytes, signGateQr } from '../../../../packages/sdk/gate-qr.ts';
import type { CardanoTicketIdentity, GateQrMessageV1, GateQrValidationResult, GateSessionInfo } from '../../../../packages/shared-types/gate-session.ts';
import type { CardanoWalletChallenge } from '../../../../packages/shared-types/wallet-signature.ts';
import vector from '../../../../tests/gate-qr-v1.fixture.json' with { type: 'json' };
import { hashToken } from '../../src/auth.ts';
import type { GateRedemptionOptions } from '../../src/gate-redemption.ts';
import type { TicketOwnershipObservation, TicketOwnershipProvider } from '../../src/ticket-ownership.ts';
import { purchaseFixture, type Session } from './purchase-fixture.ts';
import { syntheticWallet } from './wallet-proof-fixture.ts';

export const eventTime = Date.parse('2027-01-02T10:05:00Z');
const holder = syntheticWallet('B7.2a holder');
export const otherHolder = syntheticWallet('B7.2a other holder');
const route = { destinationGenesisHash: 'a1'.repeat(32), policyId: 'b2'.repeat(28) };
export const ticket = { ...route, assetNameHex: '00415aff00' };

function fixtureKey(label: string) {
  const seed = createHash('sha256').update(label, 'utf8').digest();
  return createPrivateKey({ format: 'der', type: 'pkcs8', key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]) });
}
const signingKey = fixtureKey(vector.testKeyLabel);
export const wrongKey = fixtureKey('Portkey B7.2a public wrong signing key');
export const privateKey = await crypto.subtle.importKey(
  'pkcs8', Uint8Array.from(signingKey.export({ format: 'der', type: 'pkcs8' })), 'Ed25519', false, ['sign'],
);

export function signed(message: GateQrMessageV1, key = signingKey) {
  const signature = sign(null, encodeGateQrSigningBytes(message), key).toString('hex');
  return encodeGateQr({ ...message, signature });
}

export function decode(qr: string) {
  const payload = decodeGateQr(qr);
  assert.ok(payload);
  return payload;
}

type Found = Extract<TicketOwnershipObservation, { state: 'found' }>;

export async function gateQrFixture(t: TestContext, { student = false, enabled = true, persistent = false } = {}) {
  const directory = persistent ? await mkdtemp(join(tmpdir(), 'portkey-gate-')) : undefined;
  const authKey = randomBytes(32);
  const state = { time: eventTime, calls: 0, height: 100, hash: 'ae'.repeat(32),
    override: undefined as TicketOwnershipProvider['readTicket'] | undefined };
  let ownership: Omit<Found, 'observation'>;
  const now = () => state.time;
  function read(ticketId: Readonly<CardanoTicketIdentity>): TicketOwnershipObservation {
    assert.deepEqual(ticketId, ticket);
    return { ...ownership, observation: { blockHeight: state.height, blockHash: state.hash, observedAtUnixMs: now() } };
  }
  const provider: TicketOwnershipProvider = {
    async readTicket(ticketId, signal) {
      state.calls++;
      return state.override ? state.override(ticketId, signal) : read(ticketId);
    },
  };
  const gateSessions = { route, ownershipProvider: provider };
  const connections = new Set<Awaited<ReturnType<typeof purchaseFixture>>>();
  async function openConnection(config: typeof gateSessions | null, gateRedemption?: GateRedemptionOptions) {
    const connection = await purchaseFixture({
      path: directory && join(directory, 'backend.sqlite'), authKey, now, purchases: () => ({}), gateSessions: config ?? undefined, gateRedemption,
    });
    connections.add(connection);
    return connection;
  }
  t.after(async () => {
    try { await Promise.all([...connections].map((connection) => connection.close())); }
    finally { if (directory) await rm(directory, { recursive: true, force: true }); }
  });
  const app = await openConnection(enabled ? gateSessions : null);
  const owner = await app.signIn('qr-owner@example.test');
  const attendee = await app.signIn('qr-attendee@example.test');
  const scanner = await app.signIn('qr-staff@example.test');
  const event = await app.createEvent(owner, 'QR test event');
  const tier = event.tiers[student ? 0 : 1];
  ownership = { state: 'found', ticket, eventId: event.id, tierId: tier.id, ownerPaymentKeyHash: holder.paymentKeyHash, status: 'admissible' };

  const base = `/events/${event.id}`;
  const scanPath = `${base}/gate-qr/validate`;
  const tokenHash = (account: Session) => hashToken(account.cookie.split('=')[1]);
  const userId = (account: Session) => String(app.db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(tokenHash(account))?.user_id);
  function grant(account = scanner, gate: string | null = 'north', role = 'scanner', eventId = event.id) {
    app.db.prepare(`
      INSERT INTO event_staff (event_id, user_id, role, gate, assigned_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(event_id, user_id, role) DO UPDATE SET gate = excluded.gate
    `).run(eventId, userId(account), role, gate, now());
  }

  async function activate(connection = app, selectedTicket = ticket, login = attendee, eventId = event.id) {
    const path = `/events/${eventId}/gate-sessions`;
    const issued = await connection.request<CardanoWalletChallenge>('POST', `${path}/challenge`, login, {
      policyId: selectedTicket.policyId, assetNameHex: selectedTicket.assetNameHex, addressHex: holder.addressHex,
      temporaryPublicKey: vector.temporaryPublicKeyHex,
    });
    assert.equal(issued.status, 200, JSON.stringify(issued.data));
    const activated = await connection.request<GateSessionInfo>('POST', path, login, holder.signChallenge(issued.data));
    assert.equal(activated.status, 201, JSON.stringify(activated.data));
    return activated.data;
  }
  async function render(session: GateSessionInfo) {
    const result = await signGateQr(session, privateKey, now);
    assert.ok(result);
    return result.qr;
  }
  function scan(qr: string, caller = scanner, gate: string | null = 'north') {
    return app.request<GateQrValidationResult & { error?: { code: string } }>('POST', scanPath, caller,
      gate === null ? { qr } : { qr, gate });
  }

  const session = enabled ? await activate() : undefined;
  return {
    app, state, now, read, gateSessions, owner, scanner, attendee, event, tier, base, scanPath, tokenHash, userId, grant,
    async openPeer(config: typeof gateSessions | null = gateSessions, gateRedemption?: GateRedemptionOptions) {
      assert.ok(directory, 'Peer connections require a persistent fixture database');
      return openConnection(config, gateRedemption);
    },
    async close(connection = app) {
      await connection.close();
      connections.delete(connection);
    },
    get ownership() { return ownership; },
    set ownership(value) { ownership = value; },
    get session() { assert.ok(session); return session; },
    activate, render, scan,
    async qr() { assert.ok(session); return render(session); },
    revokeScanner: () => app.request('DELETE', `${base}/staff/${userId(scanner)}/scanner`, owner),
  };
}
