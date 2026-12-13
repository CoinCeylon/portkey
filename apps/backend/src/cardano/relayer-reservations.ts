import type { DatabaseSync } from 'node:sqlite';

/** Call within the SQLite write transaction that claims or records the new relayer operation. */
export function relayerBusy(db: DatabaseSync, time: number, exceptEventId = '') {
  return !!db.prepare(`
    SELECT 1 FROM event_cardano_registry_attempts
    WHERE event_id <> ? AND state <> 'confirmed'
      AND (signed_tx IS NOT NULL OR (state = 'preparing' AND lease_until > ?))
    UNION ALL
    SELECT 1 FROM cardano_redemption_transactions t JOIN gate_redemptions r ON r.attempt_id = t.attempt_id
    WHERE r.state NOT IN ('redemption_confirmed', 'redemption_failed', 'redemption_conflict')
    LIMIT 1
  `).get(exceptEventId, time);
}
