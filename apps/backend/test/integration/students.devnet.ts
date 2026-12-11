import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openMidnightIssuer } from '../../../../contracts/midnight/src/backend-issuer.ts';
import { deriveEventNullifier, encodeEventId, encodeTierId, findMembershipPath } from '../../../../contracts/midnight/src/credential-witnesses.ts';
import { createLocalIndexer, localNetworkConfig, withLocalWallet } from '../../../../contracts/midnight/src/local-network.ts';
import { createPortkeyIssuer, readConfirmedPortkey, readFinalizedPurchasePermit, readPortkeyLedger } from '../../../../contracts/midnight/src/portkey.ts';
import type { PurchasePermitV1 } from '../../../../packages/shared-types/purchase-permit.ts';
import { createStudentIssuance } from '../../src/student-issuance.ts';
import { institutionalEmail, studentFixture } from '../support/student-fixture.ts';

const exec = promisify(execFile);
const client = fileURLToPath(new URL('../../scripts/credential-client.ts', import.meta.url));
type Locator = Pick<PurchasePermitV1, 'sourceGenesisHash' | 'sourceContractAddress' | 'permitId'>;
type Receipt = Locator & { era: string; status: string; txId: string; txHash: string; blockHeight: number; blockHash: string };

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

test('authenticated email verification issues a real Ledger 9 credential and a separate student process claims a purchase permit',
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
    const tierUuid = randomUUID();
    const tierId = encodeTierId(tierUuid);
    const buyer = '11'.repeat(28); // Synthetic Cardano payment key hash.
    const alternateBuyer = '22'.repeat(28);
    const { address } = await withLocalWallet(async (wallet, config) => {
      const operator = createPortkeyIssuer(wallet, config, issuerSecret);
      try {
        const deployment = await operator.deploy();
        const event = await operator.registerEvent(deployment.contractAddress, eventId);
        const tier = await operator.registerTier(deployment.contractAddress, eventId, tierId, true);
        for (const [operation, receipt] of [['deployment', deployment], ['event', event], ['tier', tier]] as const) {
          assert.equal(receipt.era, 'v9');
          assert.equal(receipt.status, 'SucceedEntirely');
          t.diagnostic(`${operation} address=${deployment.contractAddress} txId=${receipt.txId} txHash=${receipt.txHash} block=${receipt.blockHeight} blockHash=${receipt.blockHash}`);
        }
        await until(async () => {
          const { ledger } = await readConfirmedPortkey(config.node, operator.indexer, deployment.contractAddress);
          const key = { eventId, tierId };
          return (ledger.ticketTiers.member(key) && ledger.ticketTiers.lookup(key)) || undefined;
        }, 75_000);
        return { address: deployment.contractAddress };
      } finally {
        await operator.dispose();
      }
    });

    const directory = await mkdtemp(join(tmpdir(), 'portkey-b51-devnet-'));
    t.after(async () => {
      issuerSecret.fill(0);
      await rm(directory, { recursive: true, force: true });
    });
    const secretPath = join(directory, 'student.secret');
    const { commitment } = await studentCommand<{ commitment: string }>(['generate', secretPath], proofServer);
    assert.match(commitment, /^[a-f0-9]{64}$/);
    const secret = await readFile(secretPath);
    t.after(() => { secret.fill(0); });
    const secretMarkers = [secret.toString('hex'), secret.toString('base64'), JSON.stringify([...secret])];
    const fixtureSettings = { path: join(directory, 'backend.sqlite'), authKey: randomBytes(32), emailKey: randomBytes(32) };
    const issuer = await openMidnightIssuer(address, issuerSecret);
    const options = { ...fixtureSettings, deployment: issuer.deployment };
    let session: Awaited<ReturnType<Awaited<ReturnType<typeof studentFixture>>['signIn']>>;
    let txId: string;
    let confirmedBlockHeight: number;
    let confirmedBlockHash: string;
    try {
      const f = await studentFixture({
        ...options,
        observeRequest(path, body) {
          if (path === '/students/verification/request' || path === '/students/verification/verify') {
            const fields = path.endsWith('/verify') ? ['code', 'commitment', 'email'] : ['commitment', 'email'];
            assert.equal(JSON.stringify(Object.keys(body ?? {}).sort()), JSON.stringify(fields));
          }
          assert.ok(!secretMarkers.some((marker) => JSON.stringify(body ?? {}).includes(marker)));
        },
      });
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

    const receipt = await studentCommand<Receipt>(['claim', secretPath, address, eventUuid, tierUuid, buyer], proofServer);
    assert.equal(receipt.era, 'v9');
    assert.equal(receipt.status, 'SucceedEntirely');
    assert.equal(receipt.sourceContractAddress, address);
    const locator = {
      sourceGenesisHash: receipt.sourceGenesisHash, sourceContractAddress: address, permitId: receipt.permitId,
    };
    t.diagnostic(`student claim address=${address} txId=${receipt.txId} txHash=${receipt.txHash} block=${receipt.blockHeight} blockHash=${receipt.blockHash}`);

    const config = localNetworkConfig();
    const indexer = createLocalIndexer(config);
    try {
      const issued = await indexer.watchForTxData(txId, { maxWaitMs: 10_000 });
      assert.equal(issued.era, 'v9');
      assert.equal(issued.status, 'SucceedEntirely');
      assert.ok(issued.blockHeight <= confirmedBlockHeight);
      const registered = await readPortkeyLedger(indexer, address, {
        type: 'blockHash', blockHash: confirmedBlockHash,
      });
      const commitmentBytes = Buffer.from(commitment, 'hex');
      assert.ok(registered.registeredCredentials.member(commitmentBytes));
      assert.equal(registered.registeredCredentials.size(), 1n);
      const path = findMembershipPath(registered, commitmentBytes);
      const nullifier = deriveEventNullifier(address, eventId, secret);
      const expected: PurchasePermitV1 = {
        ...locator, eventId: eventUuid, tierId: tierUuid, buyerPaymentKeyHash: buyer, protocolVersion: 1, quantity: 1,
      };
      const found = await until(async () => {
        const state = await readFinalizedPurchasePermit(config.node, indexer, locator);
        return state.block.height >= receipt.blockHeight && state.permit ? state : undefined;
      }, 75_000);
      assert.deepEqual(found.permit, expected);
      const recovery = await studentCommand<{ permit: PurchasePermitV1 }>(
        ['locate', secretPath, address, eventUuid, tierUuid, buyer], proofServer,
      );
      assert.deepEqual(recovery.permit, expected);
      await assert.rejects(
        studentCommand(['claim', secretPath, address, eventUuid, tierUuid, alternateBuyer], proofServer),
        (error: { code?: number; stderr?: string }) =>
          error.code === 1 && error.stderr?.split('\n').includes('Event already claimed') === true,
      );
      const finalized = await readConfirmedPortkey(config.node, indexer, address);
      assert.equal(finalized.ledger.consumedNullifiers.size(), 1n);
      assert.ok(finalized.ledger.consumedNullifiers.member(nullifier));
      assert.equal(finalized.ledger.purchasePermits.size(), 1n);
      const publicPermit = JSON.stringify(found.permit);
      assert.ok(![...secretMarkers, commitment, institutionalEmail, JSON.stringify(path, (_, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value)].some((marker) => publicPermit.includes(marker)));
      t.diagnostic(`credential address=${address} txId=${txId} txHash=${issued.txHash} block=${issued.blockHeight} blockHash=${issued.blockHash}`);
      t.diagnostic(`finalized block=${found.block.height} blockHash=${found.block.hash} nullifiers=1 permits=1 duplicateBuyer=rejected permit=${publicPermit}`);
    } finally {
      await indexer.dispose();
    }
  });
