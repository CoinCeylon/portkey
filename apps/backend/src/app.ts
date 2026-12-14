import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { createAuth } from './auth.ts';
import { emailSchema } from './config.ts';
import { createEvents, createEventSchema, eventListSchema, gateSchema, organiserSchema, patchEventSchema, uuid } from './events.ts';
import { createGateCheckIns, mountGateCheckIns } from './gate-checkins.ts';
import { createGateQrValidator, mountGateQr } from './gate-qr.ts';
import { createGateRedemption, type GateRedemptionOptions } from './gate-redemption.ts';
import { createGateSessions, mountGateSessions, type GateSessionOptions } from './gate-sessions.ts';
import { ApiError, errorHandler, jsonRequired, originPolicy, parse, requestLogging, securityHeaders, type LogEntry } from './http.ts';
import type { Mailer } from './mail.ts';
import { mountCardanoRoutes, type CardanoServiceOptions } from './cardano/routes.ts';
import { mountPurchases, type PurchaseApiOptions } from './purchases.ts';
import { credentialRetryRequest, createStudentEligibility, studentChallengeRequest, studentChallengeVerification,
  type StudentEligibilityOptions } from './student-eligibility.ts';
import { acceptanceSchema, createStaff, invitationSchema, staffRole } from './staff.ts';

const portal = z.enum(['consumer', 'organiser', 'scanner']).optional();
const otpRequest = z.strictObject({ email: emailSchema, portal });
const otpVerification = z.strictObject({ email: emailSchema, portal, code: z.string().regex(/^[0-9]{6}$/) });
const scannerQuery = z.strictObject({ gate: gateSchema.optional() });

export type AppOptions = {
  db: DatabaseSync;
  mailer: Mailer;
  frontendOrigin: string;
  authKey: Buffer;
  secureCookies: boolean;
  studentEligibility?: StudentEligibilityOptions;
  purchases?: PurchaseApiOptions;
  cardano?: CardanoServiceOptions;
  gateSessions?: GateSessionOptions;
  gateRedemption?: GateRedemptionOptions;
  now?: () => number;
  log?: (entry: LogEntry) => void;
};

export function createApp({ db, mailer, frontendOrigin, authKey, secureCookies, studentEligibility, purchases = {},
  cardano, gateSessions, gateRedemption, now = Date.now,
  log = (entry) => console.info(JSON.stringify(entry)) }: AppOptions) {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestLogging(log), securityHeaders(secureCookies), originPolicy(frontendOrigin));
  app.use(express.json({ limit: '32kb' }));

  const auth = createAuth(db, authKey, secureCookies, mailer, now);
  const events = createEvents(db, now);
  const staff = createStaff(db, mailer, now);
  const api = express.Router();

  api.get('/health', (_req, res) => res.set('X-Portkey-Time', String(now())).set('Cache-Control', 'no-store').json({ status: 'ok' }));
  api.get('/ready', (_req, res) => {
    try {
      db.prepare('SELECT 1 FROM schema_migrations LIMIT 1').get();
    } catch {
      throw new ApiError(503, 'NOT_READY', 'Database is unavailable');
    }
    res.json({ status: 'ready' });
  });

  api.post('/auth/otp/request', jsonRequired, async (req, res) => {
    const { email } = parse(otpRequest, req.body);
    await auth.requestOtp(email, req.ip ?? 'unknown');
    res.status(202).json({ status: 'accepted' });
  });
  api.post('/auth/otp/verify', jsonRequired, (req, res) => {
    const { email, code } = parse(otpVerification, req.body);
    const { identity, token } = auth.verifyOtp(email, code, req.ip ?? 'unknown');
    auth.setCookie(res, token);
    res.json({ account: auth.account(identity), csrfToken: identity.csrfToken });
  });
  api.get('/auth/me', (req, res) => {
    const identity = auth.requireIdentity(req);
    res.json({ account: auth.account(identity), csrfToken: identity.csrfToken });
  });
  api.post('/auth/logout', (req, res) => {
    auth.revoke(res, auth.requireIdentity(req, true));
    res.status(204).end();
  });
  api.get('/users', (req, res) => {
    res.json({ account: auth.account(auth.requireIdentity(req)) });
  });

  if (studentEligibility) {
    const student = createStudentEligibility(db, mailer, authKey, studentEligibility, now);
    api.post('/students/verification/request', jsonRequired, async (req, res) => {
      const { id } = auth.requireIdentity(req, true);
      await student.request(id, parse(studentChallengeRequest, req.body), req.ip ?? 'unknown');
      res.status(202).json({ status: 'accepted' });
    });
    api.post('/students/verification/verify', jsonRequired, (req, res) => {
      const { id } = auth.requireIdentity(req, true);
      res.status(202).json(student.verify(id, parse(studentChallengeVerification, req.body), req.ip ?? 'unknown'));
    });
    api.get('/students/credential', (req, res) => {
      res.json(student.status(auth.requireIdentity(req).id));
    });
    api.post('/students/credential/retry', jsonRequired, (req, res) => {
      const { id } = auth.requireIdentity(req, true);
      parse(credentialRetryRequest, req.body);
      res.status(202).json(student.retry(id));
    });
  }

  api.get('/organiser/profile', (req, res) => res.json(events.profile(auth.requireIdentity(req).id)));
  api.put('/organiser/profile', jsonRequired, (req, res) => {
    res.json(events.onboard(auth.requireIdentity(req, true).id, parse(organiserSchema, req.body)));
  });

  api.get('/events', (req, res) => {
    const query = parse(eventListSchema, req.query);
    const ownerId = query.scope === 'owned' ? auth.requireIdentity(req).id : undefined;
    res.json({ events: events.list(query, ownerId) });
  });
  api.post('/events', jsonRequired, (req, res) => {
    res.status(201).json(events.create(auth.requireIdentity(req, true).id, parse(createEventSchema, req.body)));
  });
  api.get('/events/:eventId', (req, res) => {
    res.json(events.get(parse(uuid, req.params.eventId), auth.read(req)?.id));
  });
  api.patch('/events/:eventId', jsonRequired, (req, res) => {
    res.json(events.update(parse(uuid, req.params.eventId), auth.requireIdentity(req, true).id, parse(patchEventSchema, req.body)));
  });
  api.delete('/events/:eventId', (req, res) => {
    events.deleteDraft(parse(uuid, req.params.eventId), auth.requireIdentity(req, true).id);
    res.status(204).end();
  });

  api.get('/events/:eventId/staff', (req, res) => {
    res.json({ staff: staff.list(parse(uuid, req.params.eventId), auth.requireIdentity(req).id) });
  });
  api.delete('/events/:eventId/staff/:userId/:role', (req, res) => {
    staff.revoke(parse(uuid, req.params.eventId), auth.requireIdentity(req, true).id,
      parse(uuid, req.params.userId), parse(staffRole, req.params.role));
    res.status(204).end();
  });
  api.get('/events/:eventId/invitations', (req, res) => {
    res.json({ invitations: staff.listInvitations(parse(uuid, req.params.eventId), auth.requireIdentity(req).id) });
  });
  api.post('/events/:eventId/invitations', jsonRequired, async (req, res) => {
    const owner = auth.requireIdentity(req, true);
    const invite = await staff.invite(parse(uuid, req.params.eventId), owner.id, parse(invitationSchema, req.body));
    res.status(201).json(invite);
  });
  api.delete('/events/:eventId/invitations/:invitationId', (req, res) => {
    staff.revokeInvitation(parse(uuid, req.params.eventId), auth.requireIdentity(req, true).id, parse(uuid, req.params.invitationId));
    res.status(204).end();
  });
  api.post('/invitations/accept', jsonRequired, (req, res) => {
    const identity = auth.requireIdentity(req, true);
    res.json(staff.accept(identity, parse(acceptanceSchema, req.body).token));
  });

  const redemption = createGateRedemption(db, gateRedemption, now);
  api.get('/scanner/events', (req, res) => {
    const { id: accountId } = auth.requireIdentity(req);
    res.json({ accountId, events: staff.scannerEvents(accountId), redemptionEnabled: redemption.enabled });
  });
  api.get('/scanner/events/:eventId', (req, res) => {
    const { gate } = parse(scannerQuery, req.query);
    res.json(staff.scannerEvent(auth.requireIdentity(req).id, parse(uuid, req.params.eventId), gate));
  });

  mountPurchases(api, db, auth, purchases, now);
  app.locals.eventRegistration = mountCardanoRoutes(api, db, auth, staff, cardano, purchases, now);
  const sessions = createGateSessions(db, now, gateSessions);
  mountGateSessions(api, auth, sessions);
  const gateQr = createGateQrValidator(sessions, staff, now);
  mountGateQr(api, auth, gateQr);
  mountGateCheckIns(api, auth, createGateCheckIns(db, staff, gateQr));
  app.locals.gateRedemption = redemption;
  app.use('/api/v1', api);
  app.use((_req, _res) => { throw new ApiError(404, 'NOT_FOUND', 'Route is unavailable'); });
  app.use(errorHandler);
  return app;
}
