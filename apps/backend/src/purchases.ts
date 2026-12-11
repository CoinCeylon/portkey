import type { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { createAuth } from './auth.ts';
import { createEventRegistration, matchesPurchaseSource, registrationRow, type PurchaseSource } from './event-registration.ts';
import { uuid } from './events.ts';
import { ApiError, jsonRequired, parse } from './http.ts';
import { PurchaseRelayError, type createPurchaseRelay } from './purchase-relay.ts';
import { studentDeploymentMatches } from './purchase-route.ts';

const permitIdSchema = z.string().length(64).regex(/^[0-9a-f]+$/);
const permitInput = z.strictObject({ permitId: permitIdSchema });
const empty = z.strictObject({});

export type PurchaseApiOptions = { source?: PurchaseSource; relay?: ReturnType<typeof createPurchaseRelay> };

export function mountPurchases(api: Router, db: DatabaseSync, auth: ReturnType<typeof createAuth>,
  { source, relay }: PurchaseApiOptions) {
  const registrations = createEventRegistration(db, source);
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
      state !== 'registered' || step?.student_only !== 1 ? 'REGISTRATION_NOT_READY' :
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
    const status = registrations.request(parse(uuid, req.params.eventId), identity.id);
    res.status(status.state === 'registered' ? 200 : 202).json(status);
  });
  api.get('/events/:eventId/tiers/:tierId/purchase-readiness', (req, res) => {
    const identity = auth.requireIdentity(req);
    res.json(readiness(parse(uuid, req.params.eventId), parse(uuid, req.params.tierId), identity.id));
  });

  const authorizationPath = '/events/:eventId/tiers/:tierId/purchase-authorizations';
  async function purchase(eventId: string, tierId: string, userId: string, permitId: string, recover: boolean) {
    const status = readiness(eventId, tierId, userId);
    if (status.reason === 'PURCHASES_DISABLED' || status.reason === 'ROUTE_MISMATCH' ||
        status.reason === 'ROUTE_NOT_PINNED' || status.reason === 'CREDENTIAL_DEPLOYMENT_MISMATCH') {
      return { http: 503, body: { state: 'unavailable', code: status.reason } };
    }
    if (!status.purchaseReady) throw new ApiError(409, status.reason ?? 'REGISTRATION_NOT_READY', 'The event tier is not ready for purchase');
    if (!relay) return { http: 503, body: { state: 'unavailable', code: 'PURCHASES_DISABLED' } };
    try {
      const scope = { eventId, tierId };
      const result = await (recover ? relay.recover(permitId, scope) : relay.authorize(permitId, scope));
      return { http: 200, body: { state: 'authorized', ...result } };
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
  api.post(authorizationPath, jsonRequired, async (req, res) => {
    const identity = auth.requireIdentity(req, true);
    const { permitId } = parse(permitInput, req.body);
    const result = await purchase(parse(uuid, req.params.eventId), parse(uuid, req.params.tierId), identity.id, permitId, false);
    res.status(result.http).json(result.body);
  });
  api.get(`${authorizationPath}/:permitId`, async (req, res) => {
    const identity = auth.requireIdentity(req);
    const result = await purchase(parse(uuid, req.params.eventId), parse(uuid, req.params.tierId), identity.id,
      parse(permitIdSchema, req.params.permitId), true);
    res.status(result.http).json(result.body);
  });
}
