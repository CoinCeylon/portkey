import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ed25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import type { Request, Router } from 'express';
import { z } from 'zod';
import type { CardanoTicketIdentity, GateSessionInfo } from '../../../packages/shared-types/gate-session.ts';
import type { CardanoDataSignature } from '../../../packages/shared-types/wallet-signature.ts';
import { hashToken, type createAuth } from './auth.ts';
import { parseCardanoPaymentAddress } from './cardano-address.ts';
import { transaction } from './db.ts';
import { uuid } from './events.ts';
import { ApiError, jsonRequired, parse } from './http.ts';
import { minute } from './otp.ts';
import { assetNameSchema, genesisHashSchema, ownershipUnavailable, policyIdSchema, readAdmissionTicket,
  requireFreshOwnership, requireOwnershipAtLeast, ticketRouteSchema, type CardanoOwnershipPoint,
  type TicketOwnershipProvider, type TicketRoute } from './ticket-ownership.ts';
import { createWalletChallenges } from './wallet-challenges.ts';

const purpose = 'gate-session-activate';
const lifetime = 15 * minute;
const capacity = 10_000;
const identifier = z.string().regex(/^[0-9a-f]{64}$/);
const challengeInput = z.strictObject({
  policyId: policyIdSchema,
  assetNameHex: assetNameSchema,
  addressHex: z.string().regex(/^(?:[0-9a-f]{58}|[0-9a-f]{114})$/),
  temporaryPublicKey: z.string().regex(/^[0-9a-f]{64}$/),
});
const activationInput = z.strictObject({
  challengeId: identifier,
  signature: z.string().max(10_240).regex(/^(?:[0-9a-f]{2})+$/i),
  key: z.string().max(1_024).regex(/^(?:[0-9a-f]{2})+$/i),
});
const gateContextSchema = z.strictObject({
  eventId: uuid,
  tierId: uuid,
  policyId: policyIdSchema,
  assetNameHex: assetNameSchema,
  temporaryPublicKey: challengeInput.shape.temporaryPublicKey,
  blockHeight: z.int().nonnegative(),
  blockHash: genesisHashSchema,
  predecessor: z.union([identifier, z.literal('')]),
});
const bindingSchema = z.object({ destinationGenesisHash: genesisHashSchema, context: gateContextSchema });

type Identity = { id: string; tokenHash: string };
type GateRow = {
  id: string; event_id: string; tier_id: string;
  destination_genesis_hash: string; policy_id: string; asset_name_hex: string;
  owner_payment_key_hash: string; temporary_public_key: string;
  session_hash: string; user_id: string; login_expiry: number;
  created_at: number; expires_at: number; revoked_at: number | null;
  starts_at: string; ends_at: string;
  ownership_block_height: number; ownership_block_hash: string; ownership_observed_at: number;
};

export type GateSessionOptions = { route: TicketRoute; ownershipProvider: TicketOwnershipProvider };

function invalidChallenge() {
  return new ApiError(403, 'WALLET_CHALLENGE_INVALID', 'Wallet challenge does not match the gate session');
}

export function parseGateTemporaryPublicKey(hex: string) {
  if (!identifier.safeParse(hex).success) return null;
  try {
    const raw = Buffer.from(hex, 'hex');
    const point = ed25519.Point.fromBytes(raw, false);
    return !point.is0() && point.isTorsionFree() ? raw : null;
  } catch {
    return null;
  }
}

function rowTicket(row: GateRow): CardanoTicketIdentity {
  return { destinationGenesisHash: row.destination_genesis_hash, policyId: row.policy_id, assetNameHex: row.asset_name_hex };
}

function ownershipPoint(row: GateRow): CardanoOwnershipPoint {
  return {
    blockHeight: row.ownership_block_height, blockHash: row.ownership_block_hash, observedAtUnixMs: row.ownership_observed_at,
  };
}

function requireConsistentOwnership(reading: Awaited<ReturnType<typeof readAdmissionTicket>>, previous: GateRow) {
  requireOwnershipAtLeast(reading.observation, ownershipPoint(previous));
  if (reading.observation.blockHeight === previous.ownership_block_height &&
      (reading.ownerPaymentKeyHash !== previous.owner_payment_key_hash ||
        reading.eventId !== previous.event_id || reading.tierId !== previous.tier_id)) {
    throw new ApiError(503, 'GATE_OWNERSHIP_INVALID', 'Cardano ticket ownership observation is inconsistent');
  }
}

export function createGateSessions(db: DatabaseSync, now: () => number, options?: GateSessionOptions) {
  const config = ticketRouteSchema.safeParse(options?.route);
  const route = config.success ? config.data : undefined;
  const provider = options?.ownershipProvider;
  const challenges = createWalletChallenges(db, now);
  const event = db.prepare('SELECT starts_at, ends_at FROM gate_windows WHERE id = ?');
  const tier = db.prepare('SELECT 1 FROM ticket_tiers WHERE id = ? AND event_id = ?');
  const login = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > ?');
  const joined = `
    SELECT g.*, s.user_id, s.expires_at AS login_expiry, e.starts_at, e.ends_at
    FROM gate_sessions g JOIN sessions s ON s.token_hash = g.session_hash
    JOIN gate_windows e ON e.id = g.event_id
    JOIN ticket_tiers t ON t.id = g.tier_id AND t.event_id = e.id
  `;
  const byId = db.prepare(`${joined} WHERE g.id = ? AND g.event_id = ?`);
  const open = db.prepare(`${joined} WHERE g.destination_genesis_hash = ? AND g.policy_id = ?
    AND g.asset_name_hex = ? AND g.revoked_at IS NULL`);
  const expire = db.prepare('DELETE FROM gate_sessions WHERE expires_at <= ?');
  const full = db.prepare('SELECT 1 FROM gate_sessions LIMIT 1 OFFSET ?');
  const revokeRow = db.prepare('UPDATE gate_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL');
  const insert = db.prepare(`
    INSERT INTO gate_sessions (id, destination_genesis_hash, policy_id, asset_name_hex, event_id, tier_id,
      owner_payment_key_hash, temporary_public_key, session_hash, created_at, expires_at,
      ownership_block_height, ownership_block_hash, ownership_observed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function requireConfig() {
    if (!route || !provider) throw ownershipUnavailable();
    return { route, provider };
  }

  function routeMatches(ticket: TicketRoute) {
    return route?.destinationGenesisHash === ticket.destinationGenesisHash && route.policyId === ticket.policyId;
  }

  function eventWindow(eventId: string) {
    const row = event.get(eventId) as { starts_at: string; ends_at: string } | undefined;
    if (!row) throw new ApiError(404, 'EVENT_NOT_FOUND', 'Event is unavailable');
    return { startsAt: Date.parse(row.starts_at), endsAt: Date.parse(row.ends_at) };
  }

  function requireWindow(eventId: string, time: number) {
    const { startsAt, endsAt } = eventWindow(eventId);
    if (!(time >= startsAt && time < endsAt)) throw new ApiError(409, 'GATE_ADMISSION_CLOSED', 'Event admission is closed');
    return endsAt;
  }

  function requireTier(eventId: string, tierId: string) {
    if (!tier.get(tierId, eventId)) throw new ApiError(409, 'GATE_TICKET_SCOPE_MISMATCH', 'Cardano ticket does not match the event or tier');
  }

  function findOpen(ticket: CardanoTicketIdentity) {
    return open.get(ticket.destinationGenesisHash, ticket.policyId, ticket.assetNameHex) as GateRow | undefined;
  }

  function requireLogin(identity: Identity, time: number) {
    const row = login.get(identity.tokenHash, identity.id, time) as { expires_at: number } | undefined;
    if (!row) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    return row.expires_at;
  }

  function describe(row: GateRow, time: number): GateSessionInfo {
    const ticket = rowTicket(row);
    const startsAt = Date.parse(row.starts_at);
    const endsAt = Date.parse(row.ends_at);
    const state = row.revoked_at !== null ? 'revoked' :
      time >= row.expires_at || time >= row.login_expiry || time >= endsAt ? 'expired' :
      !provider || !routeMatches(ticket) || !(time >= startsAt && time < endsAt) ? 'invalidated' : 'active';
    return {
      gateSessionId: row.id, ticket, eventId: row.event_id, tierId: row.tier_id, temporaryPublicKey: row.temporary_public_key,
      createdAtUnixMs: row.created_at, expiresAtUnixMs: Math.min(row.expires_at, row.login_expiry, endsAt), state,
    };
  }

  function requireOwned(eventId: string, id: string, identity: Identity) {
    const row = byId.get(id, eventId) as GateRow | undefined;
    if (row?.session_hash !== identity.tokenHash || row.user_id !== identity.id) {
      throw new ApiError(404, 'GATE_SESSION_NOT_FOUND', 'Gate session is unavailable');
    }
    return row;
  }

  /** Local session/key lookup. Admission must re-read Cardano. */
  function getActive(eventId: string, id: string) {
    const row = byId.get(id, eventId) as GateRow | undefined;
    if (row) {
      const info = describe(row, now());
      if (info.state === 'active') return { ...info, ownerPaymentKeyHash: row.owner_payment_key_hash, observation: ownershipPoint(row) };
    }
    return null;
  }

  return {
    async issue(eventId: string, identity: Identity, input: z.infer<typeof challengeInput>) {
      const configured = requireConfig();
      if (input.policyId !== configured.route.policyId) {
        throw new ApiError(409, 'GATE_ROUTE_MISMATCH', 'Cardano ticket does not match the configured policy');
      }
      requireWindow(eventId, now());
      const address = parseCardanoPaymentAddress(input.addressHex);
      if (!address) throw new ApiError(403, 'WALLET_ADDRESS_MISMATCH', 'A supported Cardano payment address is required');
      const key = parseGateTemporaryPublicKey(input.temporaryPublicKey);
      if (!key) throw new ApiError(400, 'GATE_TEMPORARY_KEY_INVALID', 'A valid temporary Ed25519 public key is required');
      const keyHash = Buffer.from(blake2b(key, { dkLen: 28 })).toString('hex');
      if (keyHash === address.paymentKeyHash) {
        throw new ApiError(400, 'GATE_TEMPORARY_KEY_INVALID', 'Use a temporary key distinct from the wallet payment key');
      }
      const ticket = { ...configured.route, assetNameHex: input.assetNameHex };
      const reading = await readAdmissionTicket(configured.provider, ticket, now);
      if (reading.eventId !== eventId) throw new ApiError(409, 'GATE_TICKET_SCOPE_MISMATCH', 'Cardano ticket does not match the event or tier');
      return transaction(db, () => {
        const time = now();
        requireWindow(eventId, time);
        requireTier(eventId, reading.tierId);
        requireFreshOwnership(reading.observation, time);
        const previous = findOpen(ticket);
        if (previous) requireConsistentOwnership(reading, previous);
        return challenges.issue(identity, {
          purpose, addressHex: input.addressHex, paymentKeyHash: reading.ownerPaymentKeyHash,
          destinationGenesisHash: ticket.destinationGenesisHash,
          context: {
            eventId, tierId: reading.tierId, policyId: ticket.policyId, assetNameHex: ticket.assetNameHex,
            temporaryPublicKey: input.temporaryPublicKey, blockHeight: reading.observation.blockHeight,
            blockHash: reading.observation.blockHash, predecessor: previous ? hashToken(previous.id) : '',
          },
        });
      });
    },

    async activate(eventId: string, identity: Identity, challengeId: string, proof: CardanoDataSignature) {
      const configured = requireConfig();
      const verified = challenges.verify(identity, purpose, challengeId, proof);
      const decoded = bindingSchema.safeParse(verified.signedBinding);
      if (!decoded.success || decoded.data.context.eventId !== eventId) throw invalidChallenge();
      const { destinationGenesisHash, context } = decoded.data;
      const ticket = { destinationGenesisHash, policyId: context.policyId, assetNameHex: context.assetNameHex };
      if (!routeMatches(ticket)) throw new ApiError(409, 'GATE_ROUTE_MISMATCH', 'Cardano ticket does not match the configured route');
      requireWindow(eventId, now());
      const reading = await readAdmissionTicket(configured.provider, ticket, now);
      if (reading.eventId !== eventId || reading.tierId !== context.tierId) {
        throw new ApiError(409, 'GATE_TICKET_SCOPE_MISMATCH', 'Cardano ticket does not match the event or tier');
      }
      if (parseCardanoPaymentAddress(verified.addressHex)?.paymentKeyHash !== reading.ownerPaymentKeyHash) {
        throw new ApiError(403, 'WALLET_ADDRESS_MISMATCH', 'Wallet address does not match the current ticket owner');
      }
      requireOwnershipAtLeast(reading.observation, context);

      return transaction(db, (): GateSessionInfo => {
        const time = now();
        const endsAt = requireWindow(eventId, time);
        requireTier(eventId, context.tierId);
        requireFreshOwnership(reading.observation, time);
        const expiresAtUnixMs = Math.min(time + lifetime, requireLogin(identity, time), endsAt);
        verified.consume({
          purpose, addressHex: verified.addressHex, paymentKeyHash: reading.ownerPaymentKeyHash, destinationGenesisHash, context,
        });
        expire.run(time);
        if (full.get(capacity - 1)) throw new ApiError(503, 'GATE_SESSION_CAPACITY', 'Gate sessions are temporarily unavailable');
        const previous = findOpen(ticket);
        if (previous) {
          requireConsistentOwnership(reading, previous);
          if (hashToken(previous.id) !== context.predecessor) {
            throw new ApiError(409, 'GATE_SESSION_CHANGED', 'Request a fresh wallet challenge for this ticket');
          }
          if (previous.login_expiry > time && previous.user_id !== identity.id && previous.owner_payment_key_hash === reading.ownerPaymentKeyHash) {
            throw new ApiError(409, 'GATE_SESSION_ACCOUNT_MISMATCH', 'An active gate session belongs to another account');
          }
          revokeRow.run(time, previous.id);
        }

        const id = randomBytes(32).toString('hex');
        insert.run(id, ticket.destinationGenesisHash, ticket.policyId, ticket.assetNameHex, eventId, context.tierId,
          reading.ownerPaymentKeyHash, context.temporaryPublicKey, identity.tokenHash, time, expiresAtUnixMs,
          reading.observation.blockHeight, reading.observation.blockHash, reading.observation.observedAtUnixMs);
        return { gateSessionId: id, ticket, eventId, tierId: context.tierId, temporaryPublicKey: context.temporaryPublicKey,
          createdAtUnixMs: time, expiresAtUnixMs, state: 'active' };
      });
    },

    status(eventId: string, id: string, identity: Identity) {
      const time = now();
      requireLogin(identity, time);
      return describe(requireOwned(eventId, id, identity), time);
    },

    revoke(eventId: string, id: string, identity: Identity) {
      transaction(db, () => {
        const time = now();
        requireLogin(identity, time);
        revokeRow.run(time, requireOwned(eventId, id, identity).id);
      });
    },

    getActive,

    prepareVerification(eventId: string, id: string) {
      const { provider } = requireConfig();
      const session = getActive(eventId, id);
      if (!session) throw new ApiError(409, 'GATE_SESSION_INACTIVE', 'Gate session is inactive');
      return { session, readOwnership: () => readAdmissionTicket(provider, session.ticket, now) };
    },
  };
}

export function mountGateSessions(api: Router, auth: ReturnType<typeof createAuth>, sessions: ReturnType<typeof createGateSessions>) {
  const path = '/events/:eventId/gate-sessions';
  const quotas = { challenge: [10, 120], activate: [12, 120], status: [30, 180], revoke: [10, 60] } as const;

  function caller(req: Request, operation: keyof typeof quotas) {
    const identity = auth.requireIdentity(req, operation !== 'status');
    const [accountLimit, ipLimit] = quotas[operation];
    auth.limitRequests(`gate-${operation}`, identity, req.socket.remoteAddress ?? 'unknown', accountLimit, ipLimit, 'GATE_RATE_LIMITED');
    return identity;
  }

  api.post(`${path}/challenge`, jsonRequired, async (req, res) => {
    const identity = caller(req, 'challenge');
    res.json(await sessions.issue(parse(uuid, req.params.eventId), identity, parse(challengeInput, req.body)));
  });
  api.post(path, jsonRequired, async (req, res) => {
    const identity = caller(req, 'activate');
    const { challengeId, ...proof } = parse(activationInput, req.body);
    res.status(201).json(await sessions.activate(parse(uuid, req.params.eventId), identity, challengeId, proof));
  });
  api.get(`${path}/:gateSessionId`, (req, res) => {
    const identity = caller(req, 'status');
    res.json(sessions.status(parse(uuid, req.params.eventId), parse(identifier, req.params.gateSessionId), identity));
  });
  api.delete(`${path}/:gateSessionId`, (req, res) => {
    const identity = caller(req, 'revoke');
    sessions.revoke(parse(uuid, req.params.eventId), parse(identifier, req.params.gateSessionId), identity);
    res.status(204).end();
  });
}
