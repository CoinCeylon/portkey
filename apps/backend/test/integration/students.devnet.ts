import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openMidnightIssuer, readConfirmedPortkey } from '../../../../contracts/midnight/src/backend-issuer.ts';
import { encodeEventId } from '../../../../contracts/midnight/src/credential-witnesses.ts';
import { localNetworkConfig, withLocalWallet } from '../../../../contracts/midnight/src/local-network.ts';
import { createPortkeyIssuer, readPortkeyLedger } from '../../../../contracts/midnight/src/portkey.ts';
import { createStudentIssuance } from '../../src/student-issuance.ts';
import { institutionalEmail, studentFixture } from '../support/student-fixture.ts';

const exec = promisify(execFile);
const client = fileURLToPath(new URL('../../scripts/credential-client.ts', import.meta.url));
type Receipt = { era: string; status: string; txId: string; txHash: string; blockHeight: number; blockHash: string };

async function studentCommand<T>(args: string[], proofServer: string): Promise<T> {
  const { stdout } = await exec(process.execPath, [client, ...args], {
    timeout: 300_000,
    env: {
      PORTKEY_STUDENT_PROOF_SERVER_URL: proofServer,
      MIDNIGHT_PROOF_SERVER_URL: localNetworkConfig().proofServer,
      PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED: process.env.PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED,
      PORTKEY_MIDNIGHT_NODE_PORT: process.env.PORTKEY_MIDNIGHT_NODE_PORT,
      PORTKEY_MIDNIGHT_INDEXER_PORT: process.env.PORTKEY_MIDNIGHT_INDEXER_PORT,
    },
  });
  return JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as T;
}

async function until<T>(check: () => Promise<T | undefined>, timeout: number) {
  const untilTime = Date.now() + timeout;
  do {
    const value = await check();
    if (value !== undefined) return value;
    await delay(1_000);
  } while (Date.now() < untilTime);
  throw new Error('Timed out waiting for the finalized credential state');
}

test('authenticated email verification issues a real Ledger 9 credential and a separate student process claims an event',
  { timeout: 600_000 }, async (t) => {
    const proofServer = process.env.PORTKEY_STUDENT_PROOF_SERVER_URL;
    assert.ok(proofServer, 'Configure a dedicated local student proof server');
    assert.notEqual(localNetworkConfig(proofServer).proofServer, localNetworkConfig().proofServer);
    const versionUrl = new URL('/version', proofServer);
    const proof = await fetch(versionUrl, { signal: AbortSignal.timeout(5_000), redirect: 'error' }).catch((error: unknown) => {
      throw new Error(`Dedicated student proof server unavailable at ${versionUrl.origin}`, { cause: error });
    });
    assert.ok(proof.ok, `Student proof server returned HTTP ${proof.status}`);
    assert.equal((await proof.text()).trim(), '9.0.2');

    const issuerSecret = randomBytes(32);
    const eventUuid = randomUUID();
    const eventId = encodeEventId(eventUuid);
    const { address } = await withLocalWallet(async (wallet, config) => {
      const operator = createPortkeyIssuer(wallet, config, issuerSecret);
      try {
        const deployment = await operator.deploy();
        const event = await operator.registerEvent(deployment.contractAddress, eventId);
        for (const [operation, receipt] of [['deployment', deployment], ['event', event]] as const) {
          assert.equal(receipt.era, 'v9');
          assert.equal(receipt.status, 'SucceedEntirely');
          t.diagnostic(`${operation} address=${deployment.contractAddress} txId=${receipt.txId} txHash=${receipt.txHash} block=${receipt.blockHeight} blockHash=${receipt.blockHash}`);
        }
        await until(async () => {
          const { ledger } = await readConfirmedPortkey(config.node, operator.indexer, deployment.contractAddress);
          return ledger.events.member(eventId) || undefined;
        }, 75_000);
        return { address: deployment.contractAddress };
      } finally {
        await operator.dispose();
      }
    });

    const directory = await mkdtemp(join(tmpdir(), 'portkey-b4-devnet-'));
    t.after(async () => {
      issuerSecret.fill(0);
      await rm(directory, { recursive: true, force: true });
    });
    const secretPath = join(directory, 'student.secret');
    const { commitment } = await studentCommand<{ commitment: string }>(['generate', secretPath], proofServer);
    assert.match(commitment, /^[a-f0-9]{64}$/);
    const fixtureSettings = { path: join(directory, 'backend.sqlite'), authKey: randomBytes(32), emailKey: randomBytes(32) };
    const issuer = await openMidnightIssuer(address, issuerSecret);
    const options = { ...fixtureSettings, deployment: issuer.deployment };
    let session: Awaited<ReturnType<Awaited<ReturnType<typeof studentFixture>>['signIn']>>;
    let txId: string;
    let confirmedBlockHeight: number;
    let confirmedBlockHash: string;
    try {
      const f = await studentFixture(options);
      try {
        session = await f.signIn('real-chain-student@example.test');
        assert.equal((await f.status(session)).data.state, 'unverified');
        assert.equal((await f.issue(session, institutionalEmail, commitment)).status, 202);
        const verified = await f.verify(session, institutionalEmail, commitment);
        assert.equal(verified.status, 202);
        assert.equal(verified.data.state, 'pending_registration');
        const worker = createStudentIssuance(f.db, issuer);
        const confirmed = await until(async () => {
          await worker.processOne();
          const result = await f.status(session);
          assert.equal(result.status, 200);
          assert.notEqual(result.data.state, 'terminal_failure');
          assert.notEqual(result.data.state, 'retryable_failure', result.data.failure ?? '');
          return result.data.state === 'confirmed' ? result.data : undefined;
        }, 75_000);
        assert.equal(confirmed.id, verified.data.id);
        assert.ok(confirmed.txId && confirmed.confirmedBlockHash && confirmed.confirmedBlockHeight);
        ({ txId, confirmedBlockHeight, confirmedBlockHash } = confirmed);
        const other = await f.signIn('duplicate-email@example.test');
        const alternate = await studentCommand<{ commitment: string }>(['generate', join(directory, 'other.secret')], proofServer);
        assert.equal((await f.issue(other, institutionalEmail, alternate.commitment)).status, 202);
        assert.equal((await f.verify(other, institutionalEmail, alternate.commitment)).status, 409);
        assert.equal((await f.status(other)).data.state, 'unverified');
        assert.equal(f.db.prepare('SELECT count(*) AS count FROM student_credentials').get()?.count, 1);
        t.diagnostic('Synthetic email. Verification HTTP 202, credential HTTP 200 confirmed, second account HTTP 409.');
      } finally {
        await f.close();
      }
    } finally {
      await issuer.close();
    }

    const reopenedIssuer = await openMidnightIssuer(address, issuerSecret);
    try {
      const reopened = await studentFixture({ ...fixtureSettings, deployment: reopenedIssuer.deployment });
      try {
        assert.equal((await reopened.status(session)).data.txId, txId);
        assert.equal(await createStudentIssuance(reopened.db, reopenedIssuer).processOne(), false);
      } finally {
        await reopened.close();
      }
    } finally {
      await reopenedIssuer.close();
    }

    const claim = await studentCommand<Receipt>(['claim', secretPath, address, eventUuid], proofServer);
    assert.equal(claim.era, 'v9');
    assert.equal(claim.status, 'SucceedEntirely');
    t.diagnostic(`student claim address=${address} txId=${claim.txId} txHash=${claim.txHash} block=${claim.blockHeight} blockHash=${claim.blockHash}`);

    await withLocalWallet(async (wallet, config) => {
      const observer = createPortkeyIssuer(wallet, config, issuerSecret);
      try {
        const receipt = await observer.indexer.watchForTxData(txId, { maxWaitMs: 10_000 });
        assert.equal(receipt.era, 'v9');
        assert.equal(receipt.status, 'SucceedEntirely');
        assert.ok(receipt.blockHeight <= confirmedBlockHeight);
        const registered = await readPortkeyLedger(observer.indexer, address, {
          type: 'blockHash', blockHash: confirmedBlockHash,
        });
        assert.ok(registered.registeredCredentials.member(Buffer.from(commitment, 'hex')));
        assert.equal(registered.registeredCredentials.size(), 1n);
        const afterClaim = await until(async () => {
          const state = await readConfirmedPortkey(config.node, observer.indexer, address);
          return state.block.height >= claim.blockHeight ? state : undefined;
        }, 75_000);
        assert.equal(afterClaim.ledger.consumedNullifiers.size(), 1n);
        assert.ok(afterClaim.ledger.events.member(eventId));
        t.diagnostic(`issuer registration address=${address} txId=${txId} txHash=${receipt.txHash} block=${receipt.blockHeight} blockHash=${receipt.blockHash}`);
        t.diagnostic(`Independent finalized indexer read block=${confirmedBlockHeight} blockHash=${confirmedBlockHash} registered=1; after claim nullifiers=1`);
      } finally {
        await observer.dispose();
      }
    });
  });
