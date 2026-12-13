import { MidnightNotSubmitted } from '../../../contracts/midnight/src/fee-wallet.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './db.ts';
import { minute } from './otp.ts';

type Block = { hash: string; height: number };
export interface StudentIssuer {
  readonly deployment: string;
  inspect(commitment: string): Promise<{ registered: boolean; full: boolean; block: Block }>;
  submit(commitment: string): Promise<string>;
}

type Job = {
  credential_id: string;
  commitment: string;
  tx_id: string | null;
  submitted_at: number | null;
  resubmit_after: number;
};
type State = 'pending_registration' | 'submitted' | 'confirmed' | 'retryable_failure' | 'terminal_failure';
type Failure = 'submission_unavailable' | 'confirmation_timeout' | 'chain_unavailable' | 'tree_full';
type Update = { state: State; due: number; failure?: Failure; block?: Block; submitted?: { id: string; time: number } };

const pollDelay = 5_000;
const retryDelay = 30_000;
const confirmationTimeout = 2 * minute;
// The SDK transact TTL is 900 seconds. Allow extra time for block finalization and indexer catch-up.
const uncertaintyWindow = 17 * minute;
const leaseDuration = 20 * minute;

export function createStudentIssuance(db: DatabaseSync, issuer: StudentIssuer, now = Date.now) {
  const dueQuery = db.prepare(`
    SELECT i.credential_id, c.commitment, i.tx_id, i.submitted_at, i.resubmit_after
    FROM student_credential_issuances i JOIN student_credentials c ON c.id = i.credential_id
    WHERE i.state IN ('pending_registration', 'submitted', 'retryable_failure') AND i.next_attempt_at <= ?
      AND NOT EXISTS (SELECT 1 FROM student_credential_issuances WHERE lease_until > ?)
    ORDER BY i.next_attempt_at, i.credential_id LIMIT 1
  `);
  const leaseQuery = db.prepare(`
    UPDATE student_credential_issuances SET lease_token = ?, lease_until = ? WHERE credential_id = ?
  `);
  const guardQuery = db.prepare(`
    UPDATE student_credential_issuances SET resubmit_after = ?
    WHERE credential_id = ? AND lease_token = ?
  `);
  const beginSubmit = db.prepare(`
    UPDATE student_credential_issuances
    SET resubmit_after = ?, state = 'pending_registration', tx_id = NULL, submitted_at = NULL, failure = NULL
    WHERE credential_id = ? AND lease_token = ?
  `);
  const finishQuery = db.prepare(`
    UPDATE student_credential_issuances
    SET state = ?, next_attempt_at = ?, failure = ?, tx_id = ?, submitted_at = ?,
      confirmed_block_hash = ?, confirmed_block_height = ?, lease_token = NULL, lease_until = NULL
    WHERE credential_id = ? AND lease_token = ?
  `);

  async function processOne() {
    const token = randomUUID();
    const time = now();
    const job = transaction(db, () => {
      const next = dueQuery.get(time, time) as Job | undefined;
      if (next) leaseQuery.run(token, time + leaseDuration, next.credential_id);
      return next;
    });
    if (!job) return false;

    const finish = (result: Update) => {
      finishQuery.run(result.state, result.due, result.failure ?? null, result.submitted?.id ?? job.tx_id,
        result.submitted?.time ?? job.submitted_at, result.block?.hash ?? null, result.block?.height ?? null,
        job.credential_id, token);
    };

    let current: Awaited<ReturnType<StudentIssuer['inspect']>>;
    try {
      current = await issuer.inspect(job.commitment);
    } catch {
      finish({ state: 'retryable_failure', failure: 'chain_unavailable', due: now() + retryDelay });
      return true;
    }
    if (current.registered) {
      finish({ state: 'confirmed', block: current.block, due: now() });
      return true;
    }
    if (current.full) {
      finish({ state: 'terminal_failure', failure: 'tree_full', due: now() });
      return true;
    }

    const checkedAt = now();
    if (job.resubmit_after > checkedAt) {
      if (job.submitted_at !== null && checkedAt - job.submitted_at < confirmationTimeout) {
        finish({ state: 'submitted', due: checkedAt + pollDelay });
      } else {
        finish({ state: 'retryable_failure', due: checkedAt + retryDelay,
          failure: job.tx_id ? 'confirmation_timeout' : 'submission_unavailable' });
      }
      return true;
    }

    // Persist uncertainty before the external call, including crashes before the transaction ID is saved.
    if (!beginSubmit.run(checkedAt + uncertaintyWindow, job.credential_id, token).changes) return true;
    job.tx_id = null;
    job.submitted_at = null;
    try {
      const id = await issuer.submit(job.commitment);
      const submittedAt = now();
      guardQuery.run(submittedAt + uncertaintyWindow, job.credential_id, token);
      finish({ state: 'submitted', due: submittedAt + pollDelay, submitted: { id, time: submittedAt } });
    } catch (error) {
      guardQuery.run(error instanceof MidnightNotSubmitted ? 0 : now() + uncertaintyWindow, job.credential_id, token);
      finish({ state: 'retryable_failure', failure: 'submission_unavailable', due: now() + pollDelay });
    }
    return true;
  }

  function start(onFailure: () => void) {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let working: Promise<void>;
    function tick() {
      working = processOne().then(() => {}, onFailure).finally(() => {
        if (active) timer = setTimeout(tick, 1_000);
      });
    }
    tick();
    return async () => {
      active = false;
      clearTimeout(timer);
      await working;
    };
  }

  return { processOne, start };
}
