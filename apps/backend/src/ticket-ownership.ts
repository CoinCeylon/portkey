import { z } from 'zod';
import type { CardanoTicketIdentity } from '../../../packages/shared-types/gate-session.ts';
import { uuid } from './events.ts';
import { ApiError } from './http.ts';

export const genesisHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const policyIdSchema = z.string().regex(/^[0-9a-f]{56}$/);
export const assetNameSchema = z.string().regex(/^(?:[0-9a-f]{2}){0,32}$/);
// Stable reads include network identity, both tips, asset UTxOs and canonical
// blocks. Still bounded by the scanner request and redemption lease. This
// changes only the I/O timeout, never the age of acceptable evidence.
export const CARDANO_READ_DEADLINE_MS = 8_000;
export const ticketRouteSchema = z.strictObject({ destinationGenesisHash: genesisHashSchema, policyId: policyIdSchema });
export const ticketSchema = ticketRouteSchema.extend({ assetNameHex: assetNameSchema });
export const pointSchema = z.strictObject({
  blockHeight: z.int().nonnegative(),
  blockHash: genesisHashSchema,
  observedAtUnixMs: z.int().nonnegative(),
});
const ownershipSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('unavailable') }),
  z.strictObject({ state: z.literal('unknown'), ticket: ticketSchema, observation: pointSchema }),
  z.strictObject({
    state: z.literal('found'),
    ticket: ticketSchema,
    eventId: uuid,
    tierId: uuid,
    ownerPaymentKeyHash: policyIdSchema.nullable(),
    status: z.enum(['admissible', 'ineligible', 'redeemed', 'cancelled', 'resale_locked']),
    observation: pointSchema,
  }),
]);

export type TicketOwnershipObservation = z.infer<typeof ownershipSchema>;
export type CardanoOwnershipPoint = z.infer<typeof pointSchema>;
export type TicketRoute = z.infer<typeof ticketRouteSchema>;

export interface TicketOwnershipProvider {
  /** Read the exact admission user token from a fresh, canonical Cardano view. Honor signal cancellation. */
  readTicket(ticket: Readonly<CardanoTicketIdentity>, signal: AbortSignal): Promise<TicketOwnershipObservation>;
}

export function ownershipUnavailable() {
  return new ApiError(503, 'GATE_OWNERSHIP_UNAVAILABLE', 'Authoritative Cardano ticket ownership is unavailable');
}

export function requireFreshOwnership(point: CardanoOwnershipPoint, now: number) {
  if (point.observedAtUnixMs > now || now - point.observedAtUnixMs > 30_000) {
    throw new ApiError(503, 'GATE_OWNERSHIP_STALE', 'Cardano ticket ownership observation is stale');
  }
}

export function requireOwnershipAtLeast(point: CardanoOwnershipPoint, floor: Pick<CardanoOwnershipPoint, 'blockHeight' | 'blockHash'>) {
  if (point.blockHeight < floor.blockHeight || (point.blockHeight === floor.blockHeight && point.blockHash !== floor.blockHash)) {
    throw new ApiError(503, 'GATE_OWNERSHIP_STALE', 'Cardano ticket ownership observation is stale');
  }
}

/** Covers the caller's wait even when an adapter fails to honor its abort signal. */
export async function withCardanoDeadline<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs = CARDANO_READ_DEADLINE_MS): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(ownershipUnavailable());
        controller.abort();
      }, timeoutMs);
    });
    return await Promise.race([deadline, run(controller.signal)]);
  } finally {
    clearTimeout(timer);
  }
}

export async function readAdmissionTicket(provider: TicketOwnershipProvider, ticket: CardanoTicketIdentity, now: () => number) {
  let response: unknown;
  try {
    response = await withCardanoDeadline((signal) => provider.readTicket({ ...ticket }, signal));
  } catch {
    throw ownershipUnavailable();
  }
  const result = ownershipSchema.safeParse(response);
  if (!result.success) {
    throw new ApiError(503, 'GATE_OWNERSHIP_INVALID', 'Cardano ticket ownership response is invalid');
  }
  const reading = result.data;
  if (reading.state === 'unavailable') throw ownershipUnavailable();
  if (reading.ticket.destinationGenesisHash !== ticket.destinationGenesisHash || reading.ticket.policyId !== ticket.policyId ||
      reading.ticket.assetNameHex !== ticket.assetNameHex) {
    throw new ApiError(503, 'GATE_OWNERSHIP_INVALID', 'Cardano ticket ownership response does not match the requested asset');
  }
  requireFreshOwnership(reading.observation, now());
  if (reading.state === 'unknown') throw new ApiError(404, 'GATE_TICKET_NOT_FOUND', 'Cardano ticket is unavailable');
  if (reading.status !== 'admissible' || !reading.ownerPaymentKeyHash) {
    throw new ApiError(409, 'GATE_TICKET_INELIGIBLE', 'Cardano ticket is ineligible for admission');
  }
  return { ...reading, ownerPaymentKeyHash: reading.ownerPaymentKeyHash };
}
