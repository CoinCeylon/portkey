import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { chargeQuota, hashToken, newToken } from './auth.ts';
import { emailSchema } from './config.ts';
import { transaction } from './db.ts';
import { gateSchema, requireEventOwner } from './events.ts';
import { ApiError } from './http.ts';
import type { Mailer } from './mail.ts';

const hour = 3_600_000;
export const staffRole = z.enum(['registration', 'scanner']);
export const invitationSchema = z.strictObject({ email: emailSchema, role: staffRole, gate: gateSchema.optional() });
export const acceptanceSchema = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
type Role = z.infer<typeof staffRole>;
type Invitation = {
  id: string; event_id: string; recipient_email: string; role: Role; gate: string | null; expires_at: number;
  accepted_at: number | null; revoked_at: number | null; delivered_at: number | null;
};

type ScannerRow = {
  id: string; title: string; venue: string; city: string; starts_at: string; ends_at: string;
  time_zone: string; authorised_as: 'owner' | 'scanner'; gate: string | null;
};

export function createStaff(db: DatabaseSync, mailer: Mailer, now: () => number) {
  const summarizeInvitation = (row: Invitation) => ({
    id: row.id,
    email: row.recipient_email,
    role: row.role,
    gate: row.gate,
    expiresAt: new Date(row.expires_at).toISOString(),
    status: row.accepted_at !== null ? 'accepted'
      : row.revoked_at !== null ? 'revoked'
      : row.expires_at <= now() ? 'expired'
      : row.delivered_at !== null ? 'pending' : 'sending',
  });
  const scannerRows = db.prepare(`
    SELECT e.id, e.title, e.venue, e.city, e.starts_at, e.ends_at, e.time_zone,
      CASE WHEN e.owner_id = ? THEN 'owner' ELSE 'scanner' END AS authorised_as,
      CASE WHEN e.owner_id = ? THEN NULL ELSE s.gate END AS gate
    FROM events e
    LEFT JOIN event_staff s ON s.event_id = e.id AND s.user_id = ? AND s.role = 'scanner'
    WHERE (e.owner_id = ? OR s.user_id IS NOT NULL) AND (? IS NULL OR e.id = ?)
    ORDER BY e.starts_at, e.id
  `);
  const scannerView = (row: ScannerRow) => ({
    id: row.id, title: row.title, venue: row.venue, city: row.city, startsAt: row.starts_at,
    endsAt: row.ends_at, timeZone: row.time_zone, authorisedAs: row.authorised_as, gate: row.gate,
  });

  return {
    list(eventId: string, ownerId: string) {
      requireEventOwner(db, eventId, ownerId);
      return db.prepare(`
        SELECT s.user_id AS userId, u.email, s.role, s.gate FROM event_staff s
        JOIN users u ON u.id = s.user_id WHERE s.event_id = ? ORDER BY u.email, s.role
      `).all(eventId);
    },
    listInvitations(eventId: string, ownerId: string) {
      requireEventOwner(db, eventId, ownerId);
      return (db.prepare('SELECT id, event_id, recipient_email, role, gate, expires_at, accepted_at, revoked_at, delivered_at FROM invitations WHERE event_id = ? ORDER BY created_at DESC, id')
        .all(eventId) as Invitation[]).map(summarizeInvitation);
    },
    async invite(eventId: string, ownerId: string, input: z.infer<typeof invitationSchema>) {
      const id = randomUUID();
      const token = newToken();
      const time = now();
      const expires = time + 24 * hour;
      transaction(db, () => {
        requireEventOwner(db, eventId, ownerId);
        if (!chargeQuota(db, 'invite-owner', ownerId, time, hour, 30)) {
          throw new ApiError(429, 'INVITATION_RATE_LIMITED', 'Try again later', Math.ceil((hour - time % hour) / 1_000));
        }
        db.prepare(`
          UPDATE invitations SET revoked_at = ?
          WHERE event_id = ? AND recipient_email = ? AND role = ? AND accepted_at IS NULL AND revoked_at IS NULL
        `).run(time, eventId, input.email, input.role);
        db.prepare(`
          INSERT INTO invitations (id, event_id, recipient_email, role, gate, token_hash, created_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, eventId, input.email, input.role, input.gate ?? null, hashToken(token), time, expires);
      });

      try {
        await mailer.sendInvitation(input.email, eventId, token);
      } catch {
        db.prepare('UPDATE invitations SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), id);
        throw new ApiError(503, 'EMAIL_UNAVAILABLE', 'Email delivery is unavailable');
      }
      const row = db.prepare('UPDATE invitations SET delivered_at = ? WHERE id = ? RETURNING id, event_id, recipient_email, role, gate, expires_at, accepted_at, revoked_at, delivered_at')
        .get(now(), id) as Invitation | undefined;
      if (!row) throw new ApiError(404, 'EVENT_NOT_FOUND', 'Event is unavailable');
      return summarizeInvitation(row);
    },
    accept(user: { id: string; email: string }, token: string) {
      return transaction(db, () => {
        const time = now();
        const row = db.prepare(`
          UPDATE invitations SET accepted_at = ?, accepted_by = ?
          WHERE token_hash = ? AND recipient_email = ? AND delivered_at IS NOT NULL
            AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
          RETURNING event_id, role, gate
        `).get(time, user.id, hashToken(token), user.email, time) as Pick<Invitation, 'event_id' | 'role' | 'gate'> | undefined;
        if (!row) throw new ApiError(400, 'INVITATION_INVALID', 'Invitation is unavailable');
        db.prepare(`
          INSERT INTO event_staff (event_id, user_id, role, gate, assigned_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (event_id, user_id, role) DO UPDATE SET gate=excluded.gate, assigned_at=excluded.assigned_at
        `).run(row.event_id, user.id, row.role, row.gate, time);
        return { eventId: row.event_id, userId: user.id, role: row.role, gate: row.gate };
      });
    },
    revoke(eventId: string, ownerId: string, staffId: string, role: Role) {
      transaction(db, () => {
        requireEventOwner(db, eventId, ownerId);
        db.prepare('DELETE FROM event_staff WHERE event_id = ? AND user_id = ? AND role = ?').run(eventId, staffId, role);
        db.prepare(`
          UPDATE invitations SET revoked_at = ?
          WHERE event_id = ? AND recipient_email = (SELECT email FROM users WHERE id = ?)
            AND role = ? AND accepted_at IS NULL AND revoked_at IS NULL
        `).run(now(), eventId, staffId, role);
      });
    },
    revokeInvitation(eventId: string, ownerId: string, invitationId: string) {
      transaction(db, () => {
        requireEventOwner(db, eventId, ownerId);
        db.prepare(`
          UPDATE invitations SET revoked_at = ?
          WHERE event_id = ? AND id = ? AND accepted_at IS NULL AND revoked_at IS NULL
        `).run(now(), eventId, invitationId);
      });
    },
    scannerEvents(userId: string) {
      const rows = scannerRows.all(userId, userId, userId, userId, null, null) as ScannerRow[];
      if (!rows.length) throw new ApiError(403, 'SCANNER_FORBIDDEN', 'Scanning access is unavailable');
      return rows.map(scannerView);
    },
    scannerEvent(userId: string, eventId: string, gate?: string) {
      const row = scannerRows.get(userId, userId, userId, userId, eventId, eventId) as ScannerRow | undefined;
      if (!row || (gate && row.gate && row.gate !== gate)) {
        throw new ApiError(403, 'SCANNER_FORBIDDEN', 'Scanning access is unavailable');
      }
      return scannerView(row);
    },
  };
}
