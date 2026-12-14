import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { MIN_SCRIPT_LOVELACE } from '../../../packages/sdk/cardano/blueprint.ts';
import { transaction } from './db.ts';
import { ApiError, parse } from './http.ts';

export const uuid = z.uuid().regex(/^[0-9a-f-]+$/).refine((id) => id !== '00000000-0000-0000-0000-000000000000');
export const gateSchema = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

// Drafts can contain cheaper tiers. Reject them before either chain freezes the sale terms.
export function requireRegistrablePrices(db: DatabaseSync, eventId: string) {
  if (db.prepare('SELECT 1 FROM ticket_tiers WHERE event_id = ? AND price_lovelace < ? LIMIT 1')
    .get(eventId, MIN_SCRIPT_LOVELACE)) {
    throw new ApiError(409, 'TIER_PRICE_TOO_LOW', 'Cardano registration requires at least 2 tADA per ticket tier');
  }
}
const text = (max: number) => z.string().trim().min(1).max(max);
const timestamp = z.iso.datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)))
  .transform((value) => new Date(value).toISOString());
const timeZone = z.string().max(64).refine((value) => {
  if (value !== 'UTC' && !/^[a-zA-Z]+(?:[_+-]?[a-zA-Z0-9]+)*\/[a-zA-Z0-9_+/-]+$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
});
const tierFields = {
  name: text(80),
  priceLovelace: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  supply: z.number().int().min(1).max(1_000_000),
  studentOnly: z.boolean(),
};
const tier = z.strictObject(tierFields);
const editTier = z.strictObject({ ...tierFields, id: uuid.optional() });
const eventFields = {
  title: text(120),
  description: text(5_000),
  poster: z.enum(['/posters/kelaniya.jpg', '/posters/colombo.jpg', '/posters/mora.jpg', '/posters/rooftop.jpg']).optional(),
  doorsNote: z.string().trim().max(300).optional(),
  venue: text(200),
  city: text(100),
  category: z.enum(['Campus', 'Concerts']),
  startsAt: timestamp,
  endsAt: timestamp,
  timeZone,
  resaleCapBps: z.number().int().min(10_000).max(15_000),
  royaltyBps: z.number().int().min(0).max(2_000),
};
const eventSettingKeys = Object.keys(eventFields) as (keyof typeof eventFields)[];
const visibility = z.enum(['draft', 'listed']);
const eventInput = z.strictObject({ ...eventFields, tiers: z.array(tier).min(1).max(20) });
const eventValues = z.strictObject({ ...eventFields, visibility, tiers: z.array(editTier).min(1).max(20) })
  .superRefine((value, ctx) => {
    if (value.startsAt >= value.endsAt) {
      ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'Event must end after it starts' });
    }
    const names = new Set(value.tiers.map(({ name }) => name.normalize('NFC').toLowerCase()));
    const ids = value.tiers.flatMap(({ id }) => id ? [id] : []);
    if (names.size !== value.tiers.length || new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', path: ['tiers'], message: 'Tier names and IDs must be unique' });
    }
  });
export const createEventSchema = eventInput;
export const patchEventSchema = z.strictObject({
  ...eventFields, visibility, tiers: z.array(editTier).min(1).max(20),
}).partial().refine((value) => Object.keys(value).length > 0);
export const eventListSchema = z.strictObject({
  scope: z.enum(['public', 'owned']).default('public'),
  limit: z.string().regex(/^[1-9][0-9]?$/).transform(Number).pipe(z.number().max(50)).default(20),
  offset: z.string().regex(/^(0|[1-9][0-9]{0,5})$/).transform(Number).default(0),
});
export const organiserSchema = z.strictObject({ displayName: text(100).refine((name) => name.length >= 2) });

type EventRow = {
  id: string; owner_id: string; title: string; description: string; venue: string; city: string;
  category: 'Campus' | 'Concerts'; starts_at: string; ends_at: string; time_zone: string;
  visibility: z.infer<typeof visibility>; chain_status: 'unregistered';
  poster: string | null; doors_note: string;
  resale_cap_bps: number; royalty_bps: number;
};
type TierRow = { id: string; name: string; price_lovelace: number; supply: number; student_only: number };

export function requireEventOwner(db: DatabaseSync, id: string, userId: string) {
  const row = db.prepare('SELECT * FROM events WHERE id = ? AND owner_id = ?').get(id, userId) as EventRow | undefined;
  if (!row) throw new ApiError(404, 'EVENT_NOT_FOUND', 'Event is unavailable');
  return row;
}

export function createEvents(db: DatabaseSync, now: () => number) {
  const registration = db.prepare('SELECT state FROM event_midnight_registrations WHERE event_id = ?');
  const cardanoRegistration = db.prepare(`
    SELECT 1 FROM event_registration_jobs WHERE event_id = ?
    UNION ALL SELECT 1 FROM event_cardano_registry_attempts WHERE event_id = ?
    UNION ALL SELECT 1 FROM event_cardano_registries WHERE event_id = ? LIMIT 1
  `);
  const settingsFrozen = (id: string) => Boolean(registration.get(id) || cardanoRegistration.get(id, id, id));
  const opening = db.prepare('SELECT starts_at FROM gate_windows WHERE id = ? AND starts_at < ?');
  const serialize = (row: EventRow) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    poster: row.poster ?? (row.category === 'Concerts' ? '/posters/colombo.jpg' : '/posters/kelaniya.jpg'),
    doorsNote: row.doors_note,
    settingsFrozen: settingsFrozen(row.id),
    venue: row.venue,
    city: row.city,
    category: row.category,
    startsAt: row.starts_at,
    admissionOpensAt: opening.get(row.id, row.starts_at)?.starts_at as string | undefined,
    endsAt: row.ends_at,
    timeZone: row.time_zone,
    visibility: row.visibility,
    chainStatus: (registration.get(row.id)?.state ?? row.chain_status) as
      'unregistered' | 'pending' | 'unavailable' | 'conflict' | 'registered',
    resaleCapBps: row.resale_cap_bps,
    royaltyBps: row.royalty_bps,
    studentClaimLimit: 1,
    tiers: (db.prepare('SELECT id, name, price_lovelace, supply, student_only FROM ticket_tiers WHERE event_id = ? ORDER BY position')
      .all(row.id) as TierRow[]).map((tier) => ({
      id: tier.id, name: tier.name, priceLovelace: tier.price_lovelace, supply: tier.supply, studentOnly: Boolean(tier.student_only),
    })),
  });

  function saveTiers(eventId: string, tiers: z.infer<typeof eventValues>['tiers']) {
    db.prepare('DELETE FROM ticket_tiers WHERE event_id = ?').run(eventId);
    const insert = db.prepare(`
      INSERT INTO ticket_tiers (id, event_id, position, name, price_lovelace, supply, student_only)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    tiers.forEach((tier, position) =>
      insert.run(tier.id ?? randomUUID(), eventId, position, tier.name, tier.priceLovelace, tier.supply, Number(tier.studentOnly)));
  }

  function profile(userId: string) {
    const row = db.prepare('SELECT display_name FROM organiser_profiles WHERE user_id = ?').get(userId);
    if (!row) throw new ApiError(404, 'ORGANISER_NOT_FOUND', 'Organiser profile is unavailable');
    return { displayName: String(row.display_name) };
  }

  return {
    profile,
    onboard(userId: string, input: z.infer<typeof organiserSchema>) {
      db.prepare(`
        INSERT INTO organiser_profiles (user_id, display_name, updated_at) VALUES (?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET display_name=excluded.display_name, updated_at=excluded.updated_at
      `).run(userId, input.displayName, now());
      return profile(userId);
    },
    list(query: z.infer<typeof eventListSchema>, ownerId: string | undefined) {
      const rows = query.scope === 'owned'
        ? db.prepare('SELECT * FROM events WHERE owner_id = ? ORDER BY starts_at, id LIMIT ? OFFSET ?')
          .all(ownerId ?? null, query.limit, query.offset)
        : db.prepare("SELECT * FROM events WHERE visibility = 'listed' ORDER BY starts_at, id LIMIT ? OFFSET ?")
          .all(query.limit, query.offset);
      return (rows as EventRow[]).map(serialize);
    },
    get(id: string, userId: string | undefined) {
      const row = db.prepare("SELECT * FROM events WHERE id = ? AND (visibility = 'listed' OR owner_id = ?)")
        .get(id, userId ?? null) as EventRow | undefined;
      if (!row) throw new ApiError(404, 'EVENT_NOT_FOUND', 'Event is unavailable');
      return serialize(row);
    },
    create(userId: string, input: z.infer<typeof createEventSchema>) {
      const id = randomUUID();
      const data = parse(eventValues, { ...input, visibility: 'draft' });
      return transaction(db, () => {
        if (!db.prepare('SELECT 1 FROM organiser_profiles WHERE user_id = ?').get(userId)) {
          throw new ApiError(403, 'ORGANISER_REQUIRED', 'An organiser profile is required');
        }
        const time = now();
        db.prepare(`
          INSERT INTO events (id, owner_id, title, description, venue, city, category, starts_at, ends_at,
            time_zone, visibility, resale_cap_bps, royalty_bps, poster, doors_note, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, userId, data.title, data.description, data.venue, data.city, data.category,
          data.startsAt, data.endsAt, data.timeZone, data.visibility, data.resaleCapBps, data.royaltyBps,
          data.poster ?? null, data.doorsNote ?? '', time, time);
        saveTiers(id, data.tiers);
        return serialize(requireEventOwner(db, id, userId));
      });
    },
    update(id: string, userId: string, patch: z.infer<typeof patchEventSchema>) {
      return transaction(db, () => {
        const { chainStatus: _chain, studentClaimLimit: _limit, id: _id, settingsFrozen: frozen,
          admissionOpensAt: _opening, ...previous } =
          serialize(requireEventOwner(db, id, userId));
        const data = parse(eventValues, { ...previous, ...patch });
        if (frozen && (eventSettingKeys.some((key) => data[key] !== previous[key]) ||
            data.tiers.length !== previous.tiers.length || data.tiers.some((tier, index) => {
              const saved = previous.tiers[index];
              return tier.id !== saved.id || tier.name !== saved.name || tier.priceLovelace !== saved.priceLovelace ||
                tier.supply !== saved.supply || tier.studentOnly !== saved.studentOnly;
            }))) {
          throw new ApiError(409, 'EVENT_SETTINGS_FROZEN', 'Event and tier settings are frozen after a registration request');
        }
        if (frozen) {
          // A visibility change must not rewrite a nullable poster with its presentation default.
          db.prepare('UPDATE events SET visibility=?, updated_at=? WHERE id=? AND owner_id=?')
            .run(data.visibility, now(), id, userId);
          return serialize(requireEventOwner(db, id, userId));
        }
        if (patch.tiers) {
          const existingIds = new Set(previous.tiers.map((tier) => tier.id));
          if (data.tiers.some(({ id }) => id && !existingIds.has(id))) {
            throw new ApiError(400, 'INVALID_TIER', 'Tier ID is unavailable for this event');
          }
          saveTiers(id, data.tiers);
        }
        db.prepare(`
          UPDATE events SET title=?, description=?, venue=?, city=?, category=?, starts_at=?, ends_at=?,
            time_zone=?, visibility=?, resale_cap_bps=?, royalty_bps=?, poster=?, doors_note=?, updated_at=? WHERE id=? AND owner_id=?
        `).run(data.title, data.description, data.venue, data.city, data.category, data.startsAt, data.endsAt,
          data.timeZone, data.visibility, data.resaleCapBps, data.royaltyBps, data.poster ?? null, data.doorsNote ?? '', now(), id, userId);
        return serialize(requireEventOwner(db, id, userId));
      });
    },
    deleteDraft(id: string, userId: string) {
      transaction(db, () => {
        const row = requireEventOwner(db, id, userId);
        if (settingsFrozen(id)) {
          throw new ApiError(409, 'EVENT_SETTINGS_FROZEN', 'A registration request already exists');
        }
        if (row.visibility !== 'draft') throw new ApiError(409, 'EVENT_NOT_DRAFT', 'Return the event to draft first');
        db.prepare('DELETE FROM events WHERE id = ? AND owner_id = ?').run(id, userId);
      });
    },
  };
}
