import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migrations = ['001_initial.sql', '002_indexes.sql', '003_student_credentials.sql',
  '004_purchase_relay.sql', '005_event_registration.sql', '006_wallet_challenges.sql', '007_gate_sessions.sql',
  '008_gate_checkins.sql', '009_gate_redemption.sql', '010_cardano_and_gate.sql', '011_cardano_registry_attempts.sql',
  '012_cardano_redemption_transactions.sql', '013_event_presentation.sql', '014_event_registration_jobs.sql',
  '015_gate_openings.sql'] as const;

export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA trusted_schema = OFF;');
    transaction(db, () => {
      db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT');
      let applied = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
      const legacyCardano = applied.length === 7 && applied.slice(0, 6).every((row, index) =>
        row.version === index + 1 && row.name === migrations[index]) &&
        applied[6].version === 7 && applied[6].name === '007_cardano_and_gate.sql';
      if (legacyCardano) {
        db.exec('ALTER TABLE gate_redemptions RENAME TO cardano_gate_redemptions');
        db.prepare('UPDATE schema_migrations SET version = 10, name = ? WHERE version = 7').run('010_cardano_and_gate.sql');
        const insertLegacyMigration = db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)');
        migrations.slice(6, 9).forEach((name, index) => {
          db.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
          insertLegacyMigration.run(index + 7, name);
        });
        applied = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
      }
      if (applied.some((row, index) => row.version !== index + 1 || row.name !== migrations[index])) {
        throw new Error('Unsupported database migration history');
      }
      const insert = db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)');
      migrations.slice(applied.length).forEach((name, index) => {
        db.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
        insert.run(applied.length + index + 1, name);
      });
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
