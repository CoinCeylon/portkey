import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EventRegistrationProgress, RegistrationPhase } from '../../../packages/shared-types/event-registration.ts';
import type { CardanoDataSignature } from '../../../packages/shared-types/wallet-signature.ts';
import { parseCardanoPaymentAddress } from './cardano-address.ts';
import { CARDANO_PREPROD_GENESIS_HASH, requireLivePurchaseRoute, type CardanoConfig } from './cardano/config.ts';
import { registryOrganizer, type createCardanoRegistry } from './cardano/registry.ts';
import { transaction } from './db.ts';
import { createEventRegistration, type EventRegistrationIssuer } from './event-registration.ts';
import { requireEventOwner, requireRegistrablePrices } from './events.ts';
import { ApiError } from './http.ts';
import { cardanoRouteConflict, studentDeploymentMatches, usesFixtureBuyer } from './purchase-route.ts';
import type { PurchaseApiOptions } from './purchases.ts';
import { createWalletChallenges } from './wallet-challenges.ts';

type Session = { id: string; tokenHash: string };
type Issue = EventRegistrationProgress['issue'];
type Job = {
  event_id: string; owner_id: string; address_hex: string; organizer_pkh: string;
  phase: RegistrationPhase; issue: Issue; needs_midnight: number; settings_hash: string;
};
export type OpenEventIssuer = () => Promise<EventRegistrationIssuer & { close(): Promise<void> }>;
const purpose = 'organizer-event-registration';
const leaseMs = 90_000;

export function createRegistrationWorker(db: DatabaseSync, config: CardanoConfig, purchases: PurchaseApiOptions,
  registry: ReturnType<typeof createCardanoRegistry>, now: () => number) {
  const midnight = createEventRegistration(db, purchases.source);
  const wallets = createWalletChallenges(db, now);
  const lookup = db.prepare('SELECT * FROM event_registration_jobs WHERE event_id=?');
  const jobFor = (id: string) => lookup.get(id) as Job | undefined;
  const existingRegistry = db.prepare(`
    SELECT tx_hash FROM event_cardano_registry_attempts WHERE event_id=?
    UNION ALL SELECT tx_hash FROM event_cardano_registries WHERE event_id=? LIMIT 1
  `);

  function status(id: string, owner: string): EventRegistrationProgress | null {
    requireEventOwner(db, id, owner);
    const job = jobFor(id);
    if (!job) return null;
    const hash = existingRegistry.get(id, id)?.tx_hash;
    return { eventId: id, phase: job.phase, needsMidnight: !!job.needs_midnight, issue: job.issue,
      txHash: typeof hash === 'string' ? hash : null };
  }

  // The exact same binding is reconstructed at challenge, enqueue and restart.
  function context(id: string, owner: string, addressHex: string) {
    requireEventOwner(db, id, owner);
    const pkh = parseCardanoPaymentAddress(addressHex)?.paymentKeyHash;
    if (!pkh || /^0+$/.test(pkh) || usesFixtureBuyer(pkh)) {
      throw new ApiError(400, 'ORGANIZER_WALLET_REQUIRED', 'Connect a real Cardano Preprod payment wallet.');
    }
    const { policyId, scriptAddress, destinationGenesisHash } = config;
    if (!registry.available || !policyId || !scriptAddress || destinationGenesisHash !== CARDANO_PREPROD_GENESIS_HASH) {
      throw new ApiError(503, 'CARDANO_DISABLED', 'Cardano Preprod registration is unavailable.');
    }
    if (cardanoRouteConflict(db, id, config) ||
        (existingRegistry.get(id, id) && registryOrganizer(db, config, id) !== pkh)) {
      throw new ApiError(409, 'REGISTRY_CONFLICT', 'Use the original registration wallet and Cardano route.');
    }
    requireRegistrablePrices(db, id);
    const event = db.prepare(`SELECT title, description, category, venue, city, starts_at, ends_at, time_zone,
      resale_cap_bps, royalty_bps, poster, doors_note FROM events WHERE id=?`).get(id);
    const tiers = db.prepare('SELECT * FROM ticket_tiers WHERE event_id=? ORDER BY position').all(id);
    if (!tiers.length) throw new ApiError(409, 'NO_TIERS', 'Create at least one ticket tier.');
    const student = tiers.some(tier => tier.student_only === 1);
    const { source, relay } = purchases;
    const pin = student && source && relay ? { sourceGenesisHash: source.sourceGenesisHash,
      sourceContractAddress: source.sourceContractAddress, destinationGenesisHash,
      destinationPolicyId: policyId, verificationKey: relay.verificationKey } : null;
    if (student) {
      if (!source || !pin || !purchases.openEventIssuer || !relay) {
        throw new ApiError(503, 'REGISTRATION_DISABLED', 'The Midnight issuer or purchase relay is unavailable.');
      }
      if (!studentDeploymentMatches(db, source) || relay.eventRouteStatus(id) === 'conflict') {
        throw new ApiError(409, 'ROUTE_CONFLICT', 'The issuer or relay deployment differs from this event.');
      }
      try { requireLivePurchaseRoute(config, pin); }
      catch { throw new ApiError(409, 'ROUTE_CONFLICT', 'The relay and Cardano registry routes differ.'); }
    }
    const settingsHash = createHash('sha256').update(JSON.stringify({
      event, tiers, policyId, scriptAddress, destinationGenesisHash, pin,
    })).digest('hex');
    const prior = jobFor(id);
    if (prior && (prior.settings_hash !== settingsHash || prior.organizer_pkh !== pkh ||
        prior.address_hex !== addressHex || prior.owner_id !== owner || !!prior.needs_midnight !== student)) {
      throw new ApiError(409, 'REGISTRY_CONFLICT', 'The original registration wallet, settings or route differ.');
    }
    return { pin, settingsHash, binding: { purpose, addressHex, paymentKeyHash: pkh, destinationGenesisHash,
      context: { eventId: id, policyId, settingsHash } } };
  }

  function challenge(id: string, identity: Session, addressHex: string) {
    return transaction(db, () => wallets.issue(identity, context(id, identity.id, addressHex).binding));
  }

  function request(id: string, identity: Session, proof: CardanoDataSignature & { challengeId: string }) {
    requireEventOwner(db, id, identity.id);
    const verified = wallets.verify(identity, purpose, proof.challengeId, proof);
    return transaction(db, () => {
      const { pin, settingsHash, binding } = context(id, identity.id, verified.addressHex);
      verified.consume(binding);
      if (!jobFor(id)) {
        if (pin) {
          midnight.requestPinned(id, identity.id, pin);
          if (purchases.relay?.eventRouteStatus(id) !== 'matching' || midnight.status(id).state === 'conflict') {
            throw new ApiError(409, 'ROUTE_CONFLICT', 'Midnight registration or relay configuration conflicts.');
          }
        }
        const time = now();
        db.prepare(`INSERT INTO event_registration_jobs(event_id,owner_id,address_hex,organizer_pkh,settings_hash,
          needs_midnight,phase,next_attempt_at,created_at,updated_at) VALUES (?,?,?,?,?,?,'requested',?,?,?)`)
          .run(id, identity.id, verified.addressHex, binding.paymentKeyHash, settingsHash, Number(!!pin), time, time, time);
      }
      return status(id, identity.id)!;
    });
  }

  function retry(id: string, owner: string) {
    return transaction(db, () => {
      const job = status(id, owner);
      if (!job) throw new ApiError(404, 'REGISTRATION_NOT_REQUESTED', 'Request registration with your wallet first.');
      // Only wake reconciliation. Never clear a lease, submission marker or signed transaction.
      db.prepare(`UPDATE event_registration_jobs SET next_attempt_at=? WHERE event_id=? AND lease_token IS NULL
        AND issue IS NOT NULL AND phase NOT IN ('confirmed','conflict')`).run(now(), id);
      return job;
    });
  }

  async function processOne() {
    const token = randomUUID();
    const time = now();
    const job = db.prepare(`UPDATE event_registration_jobs SET lease_token=?, lease_until=? WHERE event_id=(
      SELECT event_id FROM event_registration_jobs WHERE phase NOT IN ('confirmed','conflict')
      AND next_attempt_at<=? AND (lease_until IS NULL OR lease_until<=?)
      ORDER BY next_attempt_at,created_at,event_id LIMIT 1) RETURNING *`)
      .get(token, time + leaseMs, time, time) as Job | undefined;
    if (!job) return false;
    const { event_id: id, owner_id: owner } = job;
    let phase = job.phase;
    let issue: Issue = null;
    const heartbeat = db.prepare('UPDATE event_registration_jobs SET lease_until=? WHERE event_id=? AND lease_token=? AND lease_until>?');
    const timer = setInterval(() => {
      try { heartbeat.run(now() + leaseMs, id, token, now()); } catch { /* next write verifies the fence */ }
    }, leaseMs / 3);
    function progress(next: RegistrationPhase, uncertain = false) {
      phase = next;
      issue = uncertain ? 'uncertain' : null;
      if (!db.prepare(`UPDATE event_registration_jobs SET phase=?,issue=?,updated_at=?
        WHERE event_id=? AND lease_token=? AND lease_until>?`).run(phase, issue, now(), id, token, now()).changes) {
        throw new Error('Expired registration lease');
      }
    }

    try {
      const { pin } = context(id, owner, job.address_hex);
      if (pin) {
        if (purchases.relay?.eventRouteStatus(id) !== 'matching') throw new ApiError(409, 'ROUTE_CONFLICT', 'Missing relay pin');
        const prior = midnight.status(id);
        if (prior.state === 'conflict' || prior.state === 'unregistered') {
          throw new ApiError(409, 'MIDNIGHT_CONFLICT', 'Invalid registration state');
        }
        if (prior.state !== 'registered') {
          if (phase === 'requested') progress('midnight_event');
          const issuer = await purchases.openEventIssuer!();
          try {
            const result = await midnight.register(id, issuer, progress);
            if (result.state === 'conflict') throw new ApiError(409, 'MIDNIGHT_CONFLICT', 'Midnight settings conflict');
            if (result.state === 'unavailable') issue ??= 'unavailable';
            if (result.state !== 'registered') return true;
          } finally { await issuer.close(); }
        }
      }
      const saved = db.prepare('SELECT state FROM event_cardano_registry_attempts WHERE event_id=?').get(id);
      const waiting = saved ? !['preparing', 'prepared'].includes(String(saved.state)) : !!existingRegistry.get(id, id);
      progress(waiting ? 'cardano_finality' : 'cardano_registry');
      const result = waiting ? await registry.status(id) : await registry.register(id, owner, job.organizer_pkh);
      if (result.state === 'confirmed' && result.onChain) phase = 'confirmed';
      else if (result.state === 'conflict') { phase = 'conflict'; issue = 'conflict'; }
      else if (result.state === 'unavailable') issue ??= 'unavailable';
      else {
        phase = 'cardano_finality';
        if (result.state === 'uncertain') issue = 'uncertain';
      }
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) { phase = 'conflict'; issue = 'conflict'; }
      else issue = err instanceof ApiError && err.code === 'CARDANO_RELAYER_BUSY' ? 'relayer_busy' : 'unavailable';
    } finally {
      clearInterval(timer);
      const due = now() + (issue ? 30_000 : 5_000);
      db.prepare(`UPDATE event_registration_jobs SET phase=?,issue=?,next_attempt_at=?,updated_at=?,
        lease_token=NULL,lease_until=NULL WHERE event_id=? AND lease_token=? AND lease_until>?`)
        .run(phase, issue, due, now(), id, token, now());
    }
    return true;
  }

  function start(onFailure: () => void) {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let working: Promise<void>;
    function tick() {
      working = processOne().then(() => {}, onFailure).finally(() => {
        if (active) timer = setTimeout(tick, 1_000);
      });
    }
    tick();
    return async () => { active = false; clearTimeout(timer); await working; };
  }
  return { challenge, request, status, retry, processOne, start };
}
