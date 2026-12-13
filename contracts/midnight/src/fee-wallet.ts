import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

// Only thrown when we know the SDK never crossed the network submission boundary.
export class MidnightNotSubmitted extends Error {}

const safetyWindow = 17 * 60_000; // SDK TTL (900s) plus inclusion/indexer margin.
const defaultPath = join(homedir(), '.portkey', 'midnight-fees.sqlite');

// All local clients run as the same OS user. This database contains only a random
// lease token and expiry. No account, address, witness, seed or private configuration.
export async function withFeeWallet<T>(
  work: (beforeSend: () => void, finalized: () => void) => Promise<T>,
  options: { path?: string; now?: () => number; waitMs?: number } = {},
) {
  const { path = defaultPath, now = Date.now, waitMs = 45_000 } = options;
  const token = randomUUID();
  let db: DatabaseSync | undefined;
  let sent = false;
  let settled = false;
  try {
    mkdirSync(dirname(path), { mode: 0o700, recursive: true });
    db = new DatabaseSync(path);
    db.exec(`PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS wallet (id INTEGER PRIMARY KEY CHECK (id=1), token TEXT, expires INTEGER) STRICT;`);
    const acquire = db.prepare(`INSERT INTO wallet VALUES (1,?,?) ON CONFLICT(id)
      DO UPDATE SET token=excluded.token, expires=excluded.expires WHERE expires<=?`);
    const deadline = Date.now() + waitMs;
    while (!acquire.run(token, now() + safetyWindow, now()).changes) {
      if (Date.now() >= deadline) throw new MidnightNotSubmitted('Midnight fee wallet is busy.');
      await delay(500);
    }
    const fence = db.prepare('UPDATE wallet SET expires=? WHERE token=? AND expires>?');
    return await work(() => {
      if (sent || !fence.run(now() + safetyWindow, token, now()).changes) throw new Error('Wallet lease lost');
      sent = true;
    }, () => { settled = true; });
  } catch (error) {
    if (!sent) throw new MidnightNotSubmitted('Midnight submission did not start.');
    throw error;
  } finally {
    if (db) {
      try {
        if (!sent || settled) db.prepare('DELETE FROM wallet WHERE token=?').run(token);
        else db.prepare('UPDATE wallet SET expires=? WHERE token=?').run(now() + safetyWindow, token);
      } finally { db.close(); }
    }
  }
}
