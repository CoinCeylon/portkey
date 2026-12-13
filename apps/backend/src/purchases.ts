import type { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { createAuth } from './auth.ts';
import { createEventRegistration, matchesPurchaseSource, registrationIncomplete, registrationRow, type PurchaseSource } from './event-registration.ts';
import type { OpenEventIssuer } from './registration-worker.ts';
import { requireEventOwner, uuid } from './events.ts';
import { ApiError, jsonRequired, parse } from './http.ts';
import { PurchaseRelayError, type createPurchaseRelay, type PurchaseBinding } from './purchase-relay.ts';
import { studentDeploymentMatches } from './purchase-route.ts';
import { createWalletChallenges, type WalletChallengeBinding } from './wallet-challenges.ts';

const permitIdSchema = z.string().length(64).regex(/^[0-9a-f]+$/);
const challengeInput = z.strictObject({
  permitId: permitIdSchema, addressHex: z.string().regex(/^(?:[0-9a-f]{58}|[0-9a-f]{114})$/),
});
const authorizationInput = z.strictObject({
  permitId: permitIdSchema,
  challengeId: z.string().length(64).regex(/^[0-9a-f]+$/),
  signature: z.string().max(10_240).regex(/^(?:[0-9a-f]{2})+$/i),
  key: z.string().max(1_024).regex(/^(?:[0-9a-f]{2})+$/i),
});
const purchasePurpose = 'purchase-authorization';
const empty = z.strictObject({});

export type PurchaseApiOptions = { openEventIssuer?: OpenEventIssuer; source?: PurchaseSource; relay?: ReturnType<typeof createPurchaseRelay> };

function walletBinding(addressHex: string, binding: PurchaseBinding, relayVerificationKey: string): WalletChallengeBinding {
  const { buyerPaymentKeyHash, destinationGenesisHash, ...context } = binding;
  return { purpose: purchasePurpose, addressHex, paymentKeyHash: buyerPaymentKeyHash, destinationGenesisHash,
    context: { ...context, relayVerificationKey } };
}

export function mountPurchases(api: Router, db: DatabaseSync, auth: ReturnType<typeof createAuth>,
  { source, relay, openEventIssuer }: PurchaseApiOptions, now: () => number) {
  const registrations = createEventRegistration(db, source);
  const challenges = createWalletChallenges(db, now);
  const visible = db.prepare("SELECT visibility FROM events WHERE id = ? AND (visibility = 'listed' OR owner_id = ?)");
  const tierQuery = db.prepare('SELECT student_only FROM ticket_tiers WHERE id = ? AND event_id = ?');
  const registeredTier = db.prepare('SELECT student_only FROM event_midnight_registration_steps WHERE event_id = ? AND step_id = ?');

  function readiness(eventId: string, tierId: string, userId: string) {
    const event = visible.get(eventId, userId);
    if (!event) throw new ApiError(404, 'EVENT_NOT_FOUND', 'Event is unavailable');
    const tier = tierQuery.get(tierId, eventId);
    if (!tier) throw new ApiError(404, 'TIER_NOT_FOUND', 'Tier is unavailable for this event');
    const registration = registrationRow(db, eventId);
    const step = registeredTier.get(eventId, tierId);
    const studentOnly = tier.student_only === 1;
    const state = registration?.state ?? 'unregistered';
    const routeStatus = relay?.eventRouteStatus(eventId);
    const reason = !studentOnly ? 'TIER_NOT_STUDENT_ONLY' :
      event.visibility !== 'listed' ? 'EVENT_NOT_LISTED' :
      state !== 'registered' || step?.student_only !== 1 || registrationIncomplete(db, eventId) ? 'REGISTRATION_NOT_READY' :
      !source || !registration || !matchesPurchaseSource(registration, source) || routeStatus === 'conflict' ? 'ROUTE_MISMATCH' :
      !studentDeploymentMatches(db, source) ? 'CREDENTIAL_DEPLOYMENT_MISMATCH' :
      !relay ? 'PURCHASES_DISABLED' : routeStatus === 'missing' ? 'ROUTE_NOT_PINNED' : null;
    return { eventId, tierId, studentOnly, registrationState: state, purchaseReady: reason === null, reason };
  }

  api.get('/events/:eventId/chain-registration', (req, res) => {
    const identity = auth.requireIdentity(req);
    const id = parse(uuid, req.params.eventId);
    if (!visible.get(id, identity.id)) throw new ApiError(404, 'EVENT_NOT_FOUND', 'Event is unavailable');
    res.json(registrations.status(id));
  });
  api.post('/events/:eventId/chain-registration', jsonRequired, (req, res) => {
    const identity = auth.requireIdentity(req, true);
    parse(empty, req.body);
    const id = parse(uuid, req.params.eventId);
    requireEventOwner(db, id, identity.id);
    if (openEventIssuer || db.prepare('SELECT 1 FROM event_registration_jobs WHERE event_id=?').get(id)) {
      throw new ApiError(409, 'WALLET_REGISTRATION_REQUIRED', 'Request registration with a signed payout wallet challenge');
    }
    const status = registrations.request(id, identity.id);
    res.status(status.state === 'registered' ? 200 : 202).json(status);
  });
  api.get('/events/:eventId/tiers/:tierId/purchase-readiness', (req, res) => {
    const identity = auth.requireIdentity(req);
    res.json(readiness(parse(uuid, req.params.eventId), parse(uuid, req.params.tierId), identity.id));
  });

  const authorizationPath = '/events/:eventId/tiers/:tierId/purchase-authorizations';
  type Scope = { eventId: string; tierId: string };
  async function readyPurchase<T>(scope: Scope, userId: string, run: (relay: NonNullable<PurchaseApiOptions['relay']>) => Promise<T>) {
    const { eventId, tierId } = scope;
    const status = readiness(eventId, tierId, userId);
    if (status.reason === 'PURCHASES_DISABLED' || status.reason === 'ROUTE_MISMATCH' ||
        status.reason === 'ROUTE_NOT_PINNED' || status.reason === 'CREDENTIAL_DEPLOYMENT_MISMATCH') {
      return { http: 503, body: { state: 'unavailable', code: status.reason } };
    }
    if (!status.purchaseReady) throw new ApiError(409, status.reason ?? 'REGISTRATION_NOT_READY', 'The event tier is not ready for purchase');
    if (!relay) return { http: 503, body: { state: 'unavailable', code: 'PURCHASES_DISABLED' } };
    try {
      return { http: 200, body: await run(relay) };
    } catch (error) {
      if (!(error instanceof PurchaseRelayError)) throw error;
      switch (error.code) {
        case 'permit_not_finalized':
          return { http: 202, body: { state: 'pending', code: 'PERMIT_NOT_FINALIZED' } };
        case 'authorization_not_found':
          return { http: 202, body: { state: 'pending', code: 'AUTHORIZATION_NOT_ISSUED' } };
        case 'authorization_expired':
          return { http: 410, body: { state: 'expired', code: 'AUTHORIZATION_EXPIRED' } };
        case 'midnight_unavailable':
        case 'authorization_corrupt':
        case 'route_conflict':
        case 'route_not_pinned':
        case 'credential_deployment_mismatch':
          return { http: 503, body: { state: 'unavailable', code: error.code.toUpperCase() } };
        case 'fixture_purchase_input':
          throw new ApiError(409, 'FIXTURE_PURCHASE_INPUT', 'Use the buyer payment key hash from the Cardano wallet');
        case 'event_not_ready':
          throw new ApiError(409, 'REGISTRATION_NOT_READY', 'The event tier is not ready for purchase');
        default:
          throw new ApiError(409, 'PERMIT_MISMATCH', 'Permit does not match this event, tier or deployment');
      }
    }
  }
  api.post(`${authorizationPath}/challenge`, jsonRequired, async (req, res) => {
    const identity = auth.requireIdentity(req, true);
    auth.limitRequests('purchase-challenge', identity, req.socket.remoteAddress ?? 'unknown', 15, 120);
    const { permitId, addressHex } = parse(challengeInput, req.body);
    const scope = { eventId: parse(uuid, req.params.eventId), tierId: parse(uuid, req.params.tierId) };
    const result = await readyPurchase(scope, identity.id, (relay) => relay.withFinalizedPermit(permitId, scope,
      (binding) => challenges.issue(identity, walletBinding(addressHex, binding, relay.verificationKey))));
    res.status(result.http).json(result.body);
  });
  api.post(authorizationPath, jsonRequired, async (req, res) => {
    const identity = auth.requireIdentity(req, true);
    auth.limitRequests('purchase-submit', identity, req.socket.remoteAddress ?? 'unknown', 20, 120);
    const { permitId, challengeId, ...proof } = parse(authorizationInput, req.body);
    const scope = { eventId: parse(uuid, req.params.eventId), tierId: parse(uuid, req.params.tierId) };
    const result = await readyPurchase(scope, identity.id, async (relay) => {
      const verified = challenges.verify(identity, purchasePurpose, challengeId, proof);
      const signed = await relay.authorizeWithWalletProof(permitId, scope,
        (binding) => verified.consume(walletBinding(verified.addressHex, binding, relay.verificationKey)));
      return { state: 'authorized', ...signed };
    });
    res.status(result.http).json(result.body);
  });
  api.get(`${authorizationPath}/:permitId`, async (req, res) => {
    const identity = auth.requireIdentity(req);
    auth.limitRequests('purchase-recover', identity, req.socket.remoteAddress ?? 'unknown', 30, 180);
    const scope = { eventId: parse(uuid, req.params.eventId), tierId: parse(uuid, req.params.tierId) };
    const permitId = parse(permitIdSchema, req.params.permitId);
    const result = await readyPurchase(scope, identity.id, async (relay) =>
      ({ state: 'authorized', ...await relay.recover(permitId, scope) }));
    res.status(result.http).json(result.body);
  });
}
