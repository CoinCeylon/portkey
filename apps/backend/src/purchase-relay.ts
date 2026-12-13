import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { decodePermitId, encodePurchaseAuthorization, encodeUuid } from '../../../packages/sdk/purchase-permit.ts';
import type {
  PurchaseAuthorizationV1, PurchasePermitV1, SignedPurchaseAuthorizationV1,
} from '../../../packages/shared-types/purchase-permit.ts';
import { PURCHASE_PERMIT_VERSION } from '../../../packages/shared-types/purchase-permit.ts';
import { transaction } from './db.ts';
import { registrationIncomplete, registrationRow } from './event-registration.ts';
import { relayVerificationKey } from './purchase-relay-key.ts';
import {
  insertRoutePin, routePinStatus, studentDeploymentMatches, usesFixtureBuyer, usesFixtureRoute, type PurchaseRelayRoute,
} from './purchase-route.ts';

export type { PurchaseRelayRoute } from './purchase-route.ts';
export type PurchaseBinding = Omit<PurchaseAuthorizationV1, 'expiresAtUnixMs'>;
type FinalizedBlock = SignedPurchaseAuthorizationV1['finalizedBlock'];
export type FinalizedPermitReader = (permitId: string) => Promise<{ permit?: PurchasePermitV1; block: FinalizedBlock }>;

const relayMessages = {
  invalid_permit_id: 'Expected a canonical 32-byte Midnight permit ID',
  midnight_unavailable: 'Unable to verify canonical finalized Midnight state',
  permit_not_finalized: 'Permit was absent from the verified finalized snapshot',
  permit_mismatch: 'Finalized permit does not match the configured source or permit protocol',
  event_not_allowed: 'The event has no configured relay route',
  route_conflict: 'The event is already pinned to a different source, destination or verification key',
  authorization_corrupt: 'Saved authorization does not match the authoritative permit',
  authorization_expired: 'The saved authorization has expired',
  authorization_not_found: 'No authorization has been issued for the permit',
  permit_scope_mismatch: 'The finalized permit is for a different event or tier',
  event_not_ready: 'The event or tier is not ready for purchase',
  route_not_pinned: 'The operator must pin the purchase route first',
  credential_deployment_mismatch: 'Student issuance must use this Midnight deployment',
  fixture_purchase_input: 'A known test fixture cannot be used for this purchase',
} as const;

export class PurchaseRelayError extends Error {
  readonly code: keyof typeof relayMessages;

  constructor(code: keyof typeof relayMessages) {
    super(relayMessages[code]);
    this.code = code;
  }
}

function isHex(value: unknown, bytes: number): value is string {
  return typeof value === 'string' && value.length === bytes * 2 && /^[0-9a-f]+$/.test(value);
}

export function validateRelayRoute(route: PurchaseRelayRoute) {
  if (!isHex(route.sourceGenesisHash, 32) || !isHex(route.sourceContractAddress, 32) ||
      !isHex(route.destinationGenesisHash, 32) || !isHex(route.destinationPolicyId, 28)) {
    throw new Error('Invalid relay source or destination identity');
  }
}

/** Uses the trusted key from operator configuration, independently of the envelope. */
export function verifyPurchaseAuthorization(
  signed: SignedPurchaseAuthorizationV1, trustedVerificationKey: string, now: bigint,
): boolean {
  try {
    if (!isHex(trustedVerificationKey, 32) || signed.verificationKey !== trustedVerificationKey ||
        !isHex(signed.signature, 64)) return false;
    const expiry = signed.authorization.expiresAtUnixMs;
    if (typeof expiry !== 'string' || !/^[1-9][0-9]{0,19}$/.test(expiry)) return false;
    const expiresAtUnixMs = BigInt(expiry);
    if (now >= expiresAtUnixMs) return false;
    const publicKey = createPublicKey({
      format: 'jwk',
      key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(trustedVerificationKey, 'hex').toString('base64url') },
    });
    const message = encodePurchaseAuthorization({ ...signed.authorization, expiresAtUnixMs });
    return verify(null, message, publicKey, Buffer.from(signed.signature, 'hex'));
  } catch {
    return false;
  }
}

export function createPurchaseRelay(options: {
  db: DatabaseSync;
  route: PurchaseRelayRoute;
  allowedEventIds?: readonly string[];
  readFinalizedPermit: FinalizedPermitReader;
  signingKey: KeyObject;
  ttlMs: number;
  now?: () => number;
}) {
  const { db, signingKey, ttlMs, readFinalizedPermit, now = Date.now } = options;
  const route = { ...options.route };
  validateRelayRoute(route);
  const allowed = options.allowedEventIds && new Set(options.allowedEventIds);
  if (allowed?.size === 0 || !Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new Error('Invalid relay allowlist or TTL');
  for (const eventId of allowed ?? []) encodeUuid(eventId, 'Event ID');
  const verificationKey = relayVerificationKey(signingKey);
  const pin = { ...route, verificationKey };
  const findAuthorization = db.prepare(`
    SELECT * FROM purchase_relay_authorizations
    WHERE source_genesis_hash = ? AND source_contract_address = ? AND permit_id = ?
  `);
  const saveAuthorization = db.prepare(`
    INSERT INTO purchase_relay_authorizations (
      source_genesis_hash, source_contract_address, permit_id, event_id, tier_id, buyer_payment_key_hash,
      expires_at_unix_ms, signature,
      finalized_block_height, finalized_block_hash
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const eventRouteStatus = (eventId: string) => routePinStatus(db, eventId, pin);

  type Scope = { eventId: string; tierId: string };
  const managedEvent = db.prepare('SELECT visibility FROM events WHERE id = ?');
  const managedTier = db.prepare(`
    SELECT 1 FROM ticket_tiers t JOIN event_midnight_registration_steps s
      ON s.event_id = t.event_id AND s.step_id = t.id
    WHERE t.event_id = ? AND t.id = ? AND t.student_only = 1 AND s.student_only = 1
  `);

  async function readPermit(permitId: string, scope?: Scope) {
    try {
      decodePermitId(permitId);
    } catch {
      throw new PurchaseRelayError('invalid_permit_id');
    }
    let result;
    try {
      result = await readFinalizedPermit(permitId);
    } catch {
      throw new PurchaseRelayError('midnight_unavailable');
    }
    const { permit, block } = result;
    if (!Number.isSafeInteger(block.height) || block.height < 0 || !isHex(block.hash, 32)) {
      throw new PurchaseRelayError('midnight_unavailable');
    }
    if (!permit) throw new PurchaseRelayError('permit_not_finalized');
    const { sourceGenesisHash, sourceContractAddress, destinationGenesisHash, destinationPolicyId } = route;
    if (permit.permitId !== permitId || permit.sourceGenesisHash !== sourceGenesisHash ||
        permit.sourceContractAddress !== sourceContractAddress || permit.protocolVersion !== PURCHASE_PERMIT_VERSION ||
        permit.quantity !== 1 || !isHex(permit.buyerPaymentKeyHash, 28)) {
      throw new PurchaseRelayError('permit_mismatch');
    }
    if (scope && (scope.eventId !== permit.eventId || scope.tierId !== permit.tierId)) {
      throw new PurchaseRelayError('permit_scope_mismatch');
    }
    if (allowed && !allowed.has(permit.eventId)) throw new PurchaseRelayError('event_not_allowed');
    const binding: PurchaseBinding = {
      sourceGenesisHash, sourceContractAddress, permitId,
      protocolVersion: permit.protocolVersion, eventId: permit.eventId, tierId: permit.tierId,
      buyerPaymentKeyHash: permit.buyerPaymentKeyHash, quantity: permit.quantity,
      destinationGenesisHash, destinationPolicyId,
    };

    return { binding, block };
  }

  function checkRoute(binding: PurchaseBinding, block: FinalizedBlock, managed: boolean) {
    const { sourceGenesisHash, sourceContractAddress, eventId, tierId, buyerPaymentKeyHash } = binding;
    const event = managedEvent.get(eventId);
    if (managed || event) {
      const registration = registrationRow(db, eventId);
      if (event?.visibility !== 'listed' || registration?.state !== 'registered' ||
          registrationIncomplete(db, eventId) || !managedTier.get(eventId, tierId)) {
        throw new PurchaseRelayError('event_not_ready');
      }
      if (registration.source_network !== 'undeployed1' || registration.source_genesis_hash !== sourceGenesisHash ||
          registration.source_contract_address !== sourceContractAddress) {
        throw new PurchaseRelayError('route_conflict');
      }
      if (!studentDeploymentMatches(db, { sourceNetwork: 'undeployed1', sourceGenesisHash, sourceContractAddress })) {
        throw new PurchaseRelayError('credential_deployment_mismatch');
      }
      if (eventRouteStatus(eventId) === 'missing') throw new PurchaseRelayError('route_not_pinned');
      if (usesFixtureRoute(pin) || usesFixtureBuyer(buyerPaymentKeyHash)) throw new PurchaseRelayError('fixture_purchase_input');
      if (registration.finalized_block_height === null || block.height < registration.finalized_block_height ||
          (block.height === registration.finalized_block_height && block.hash !== registration.finalized_block_hash)) {
        throw new PurchaseRelayError('midnight_unavailable');
      }
    } else if (!allowed) {
      throw new PurchaseRelayError('event_not_allowed');
    }
    if (eventRouteStatus(eventId) === 'conflict') throw new PurchaseRelayError('route_conflict');
    return event;
  }

  async function resolve(permitId: string, scope: Scope | undefined, existingOnly: boolean,
    consume?: (binding: PurchaseBinding) => undefined): Promise<SignedPurchaseAuthorizationV1> {
    const savedExpiry = findAuthorization.get(route.sourceGenesisHash, route.sourceContractAddress, permitId);
    if (typeof savedExpiry?.event_id === 'string' && eventRouteStatus(savedExpiry.event_id) === 'matching' &&
        (!allowed || allowed.has(savedExpiry.event_id)) &&
        (!scope || savedExpiry.event_id === scope.eventId && savedExpiry.tier_id === scope.tierId) &&
        typeof savedExpiry.expires_at_unix_ms === 'number' && now() >= savedExpiry.expires_at_unix_ms) {
      throw new PurchaseRelayError('authorization_expired');
    }
    const { binding, block } = await readPermit(permitId, scope);
    return transaction(db, () => {
      const timestamp = now();
      const expiry = timestamp + ttlMs;
      if (!Number.isSafeInteger(timestamp) || timestamp < 0 || !Number.isSafeInteger(expiry)) {
        throw new Error('Invalid authorization timestamp');
      }
      const authorization = { ...binding, expiresAtUnixMs: BigInt(expiry) };
      let message;
      try {
        message = encodePurchaseAuthorization(authorization);
      } catch {
        throw new PurchaseRelayError('permit_mismatch');
      }
      const event = checkRoute(binding, block, scope !== undefined);
      const { sourceGenesisHash, sourceContractAddress, eventId, tierId, buyerPaymentKeyHash } = binding;
      const saved = findAuthorization.get(sourceGenesisHash, sourceContractAddress, permitId);
      if (saved) {
        if (saved.event_id !== eventId || saved.tier_id !== tierId ||
            saved.buyer_payment_key_hash !== buyerPaymentKeyHash || typeof saved.expires_at_unix_ms !== 'number' ||
            typeof saved.signature !== 'string' || typeof saved.finalized_block_height !== 'number' ||
            typeof saved.finalized_block_hash !== 'string') {
          throw new PurchaseRelayError('authorization_corrupt');
        }
        if (block.height < saved.finalized_block_height ||
            (block.height === saved.finalized_block_height && block.hash !== saved.finalized_block_hash)) {
          throw new PurchaseRelayError('midnight_unavailable');
        }
        if (timestamp >= saved.expires_at_unix_ms) throw new PurchaseRelayError('authorization_expired');
        const envelope = {
          authorization: { ...binding, expiresAtUnixMs: String(saved.expires_at_unix_ms) },
          signature: saved.signature, verificationKey,
          finalizedBlock: { height: saved.finalized_block_height, hash: saved.finalized_block_hash },
        };
        if (!verifyPurchaseAuthorization(envelope, verificationKey, BigInt(timestamp))) {
          throw new PurchaseRelayError('authorization_corrupt');
        }
        consume?.(binding);
        return envelope;
      }

      if (existingOnly) throw new PurchaseRelayError('authorization_not_found');
      if (!event) insertRoutePin(db, eventId, pin);
      const signature = sign(null, message, signingKey).toString('hex');
      saveAuthorization.run(sourceGenesisHash, sourceContractAddress, permitId, eventId, tierId, buyerPaymentKeyHash,
        expiry, signature, block.height, block.hash);
      consume?.(binding);
      return {
        authorization: { ...binding, expiresAtUnixMs: String(expiry) },
        signature, verificationKey, finalizedBlock: { height: block.height, hash: block.hash },
      };
    });
  }

  return {
    async withFinalizedPermit<T>(permitId: string, scope: Scope, run: (binding: PurchaseBinding) => T): Promise<T> {
      const { binding, block } = await readPermit(permitId, scope);
      return transaction(db, () => {
        checkRoute(binding, block, true);
        return run(binding);
      });
    },
    authorizeWithWalletProof: (permitId: string, scope: Scope, consume: (binding: PurchaseBinding) => undefined) =>
      resolve(permitId, scope, false, consume),
    // Trusted operator path. HTTP issuance uses authorizeWithWalletProof.
    authorize: (permitId: string, scope?: Scope) => resolve(permitId, scope, false),
    recover: (permitId: string, scope: Scope) => resolve(permitId, scope, true),
    eventRouteStatus,
    verificationKey,
  };
}
