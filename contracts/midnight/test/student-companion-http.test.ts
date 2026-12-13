import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { locatePurchasePermitHex } from '../../../packages/sdk/student-identity.ts';
import type { PurchasePermitV1 } from '../../../packages/shared-types/purchase-permit.ts';
import { StudentCompanionError, startStudentCompanionServer, type StudentPermitProver } from '../src/student-companion-http.ts';

const origin = 'http://localhost:3000';
const sourceGenesisHash = 'a1'.repeat(32);
const sourceContractAddress = 'b2'.repeat(32);
const pairingToken = 'c3'.repeat(32);

function statefulProver() {
  const permits = new Map<string, PurchasePermitV1>();
  const claimedNullifierKeys = new Set<string>();
  let claimInvocations = 0;
  let blockHeight = 100;

  const prover: StudentPermitProver = {
    proofServerUrl: 'http://127.0.0.1:16300',
    configured: true,
    async locate(input) {
      const permit = permits.get(input.permitId);
      const finalizedBlock = { height: blockHeight, hash: 'f1'.repeat(32) };
      return permit ? { state: 'finalized', permit, finalizedBlock } : { state: 'not_found', finalizedBlock };
    },
    async claim(input) {
      claimInvocations++;
      const permitId = locatePurchasePermitHex(
        input.sourceContractAddress,
        { eventId: input.eventId, tierId: input.tierId, buyerPaymentKeyHash: input.buyerPaymentKeyHash },
        input.secret,
      );
      const existing = permits.get(permitId);
      if (existing) {
        return {
          state: 'finalized',
          permitId,
          permit: existing,
          finalizedBlock: { height: blockHeight, hash: 'f1'.repeat(32) },
          recovered: true,
        };
      }
      // Enforce single-nullifier rule per student per event across tiers and buyer wallets.
      const secretHex = Buffer.from(input.secret).toString('hex');
      const nullifierKey = `${input.sourceContractAddress}:${input.eventId}:${secretHex}`;
      if (claimedNullifierKeys.has(nullifierKey)) {
        throw new StudentCompanionError(409, 'EVENT_ALREADY_CLAIMED', 'Event already claimed');
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
      claimedNullifierKeys.add(nullifierKey);
      blockHeight++;
      const permit: PurchasePermitV1 = {
        protocolVersion: 1,
        sourceGenesisHash: input.sourceGenesisHash,
        sourceContractAddress: input.sourceContractAddress,
        permitId,
        eventId: input.eventId,
        tierId: input.tierId,
        buyerPaymentKeyHash: input.buyerPaymentKeyHash,
        quantity: 1,
      };
      permits.set(permitId, permit);
      return {
        state: 'finalized',
        permitId,
        permit,
        finalizedBlock: { height: blockHeight, hash: 'f2'.repeat(32) },
        recovered: false,
        txId: 'd4'.repeat(33),
      };
    },
  };

  return {
    prover,
    getClaimInvocations: () => claimInvocations,
  };
}

test('companion enforces origin, PNA CORS, pairing token, single-flight dedup, duplicate rejection, and zero secret logs', async (t) => {
  const secret = randomBytes(32);
  const secretHex = secret.toString('hex');
  const secretBase64 = secret.toString('base64');
  const secretBytesJson = JSON.stringify([...secret]);
  const eventId = randomUUID();
  const tierId = randomUUID();
  const buyerPaymentKeyHash = 'ab'.repeat(28);
  const otherBuyer = 'cd'.repeat(28);

  const capturedLogs: string[] = [];
  t.mock.method(console, 'log', (...args: unknown[]) => capturedLogs.push(args.map(String).join(' ')));
  t.mock.method(console, 'error', (...args: unknown[]) => capturedLogs.push(args.map(String).join(' ')));

  const state = statefulProver();
  const server = await startStudentCompanionServer({
    port: 0,
    pairingToken,
    allowedOrigins: [origin],
    prover: state.prover,
  });
  t.after(() => server.close());

  // 1. Health endpoint and Private Network Access preflight headers.
  const health = await fetch(`${server.url}/health`, { headers: { Origin: origin } });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('access-control-allow-origin'), origin);
  assert.equal(health.headers.get('access-control-allow-private-network'), 'true');

  const preflight = await fetch(`${server.url}/v1/permits/claim`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Private-Network': 'true' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');

  // 2. Reject untrusted Origin and missing/wrong pairing token.
  const badOrigin = await fetch(`${server.url}/v1/permits/locate`, {
    method: 'POST',
    headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json', 'X-Portkey-Companion-Token': pairingToken },
    body: '{}',
  });
  assert.equal(badOrigin.status, 403);

  const badToken = await fetch(`${server.url}/v1/permits/locate`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Portkey-Companion-Token': '0'.repeat(64) },
    body: '{}',
  });
  assert.equal(badToken.status, 401);

  // 3. Concurrent duplicate claims coalesce via single-flight deduplication to 1 prover invocation.
  const claimBody = {
    studentSecretHex: secretHex,
    sourceNetwork: 'undeployed1',
    sourceGenesisHash,
    sourceContractAddress,
    eventId,
    tierId,
    buyerPaymentKeyHash,
  };
  const [r1, r2] = await Promise.all([
    fetch(`${server.url}/v1/permits/claim`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Portkey-Companion-Token': pairingToken },
      body: JSON.stringify(claimBody),
    }),
    fetch(`${server.url}/v1/permits/claim`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Portkey-Companion-Token': pairingToken },
      body: JSON.stringify(claimBody),
    }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const d1 = await r1.json() as { permitId: string };
  const d2 = await r2.json() as { permitId: string };
  assert.equal(d1.permitId, d2.permitId);
  assert.equal(state.getClaimInvocations(), 1);

  // 4. Subsequent locate recovers finalized permit without re-proving.
  const located = await fetch(`${server.url}/v1/permits/locate`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Portkey-Companion-Token': pairingToken },
    body: JSON.stringify({
      sourceNetwork: 'undeployed1',
      sourceGenesisHash,
      sourceContractAddress,
      permitId: d1.permitId,
    }),
  });
  assert.equal(located.status, 200);
  assert.equal(((await located.json()) as { state: string }).state, 'finalized');

  // 5. Same student trying another wallet/tier on the same event is rejected with EVENT_ALREADY_CLAIMED.
  const repeated = await fetch(`${server.url}/v1/permits/claim`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Portkey-Companion-Token': pairingToken },
    body: JSON.stringify({ ...claimBody, buyerPaymentKeyHash: otherBuyer }),
  });
  assert.equal(repeated.status, 409);
  const repeatedErr = await repeated.json() as { error: { code: string } };
  assert.equal(repeatedErr.error.code, 'EVENT_ALREADY_CLAIMED');

  // 6. Verify student secret never appeared in logs.
  const combinedLogs = capturedLogs.join('\n');
  for (const marker of [secretHex, secretBase64, secretBytesJson]) {
    assert.equal(combinedLogs.includes(marker), false);
  }
});

test('desktop grants require approval, expire, and are bound to the origin, token and companion process', async (t) => {
  const other = 'http://127.0.0.1:3000';
  const state = statefulProver();
  const token = randomBytes(32).toString('hex');
  const challenge = createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  let approved = false;
  let promptCount = 0;
  const server = await startStudentCompanionServer({
    port: 0, pairingToken, prover: state.prover,
    async approvePairing(site, match) {
      assert.equal(site, origin);
      assert.equal(match, challenge.slice(0, 6).toUpperCase());
      promptCount++;
      return approved;
    },
  });
  t.after(() => server.close());
  const health = await (await fetch(server.url + '/health', { headers: { origin } })).json();
  const instanceId = health.approvalInstanceId;
  assert.match(instanceId, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(health).includes(pairingToken), false);
  const pair = (site: string, payload: unknown = { instanceId, challenge }) => fetch(server.url + '/v1/pair', {
    method: 'POST', headers: { origin: site, 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  const locate = (site: string, provided = token) => fetch(server.url + '/v1/permits/locate', {
    method: 'POST',
    headers: { origin: site, 'content-type': 'application/json', 'x-portkey-companion-token': provided },
    body: JSON.stringify({ sourceNetwork: 'undeployed1', sourceGenesisHash, sourceContractAddress, permitId: 'aa'.repeat(32) }),
  });
  assert.equal((await pair('https://untrusted.example')).status, 403);
  assert.equal((await pair('')).status, 403);
  assert.equal((await pair(origin, { instanceId: 'other', challenge })).status, 400);
  assert.equal((await pair(origin, { instanceId, challenge, studentSecretHex: token })).status, 400);
  assert.equal((await pair(origin, { instanceId, challenge: 'bad' })).status, 400);
  assert.equal(promptCount, 0);
  assert.equal((await pair(origin)).status, 403);
  assert.equal((await locate(origin)).status, 401);
  approved = true;
  const response = await pair(origin);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const receipt = await response.json();
  assert.deepEqual(Object.keys(receipt).sort(), ['challenge', 'instanceId', 'validForMs']);
  assert.equal(receipt.challenge, challenge);
  assert.equal(receipt.instanceId, instanceId);
  assert.equal(receipt.validForMs, 60 * 60_000);
  assert.equal((await locate(origin)).status, 200);
  assert.equal((await locate(other)).status, 401);
  assert.equal((await locate(origin, challenge)).status, 401);
  assert.equal((await pair(origin)).status, 409);
  assert.equal(promptCount, 2);
  t.mock.method(Date, 'now', () => now + receipt.validForMs + 10_000);
  assert.equal((await locate(origin)).status, 401);
  assert.equal(state.getClaimInvocations(), 0);
});

test('only one desktop prompt may run and disconnect cancels approval even if the dialog later accepts', async (t) => {
  let onPrompt!: () => void;
  let onAbort!: () => void;
  const pending = new Promise<void>((resolve) => { onPrompt = resolve; });
  const aborted = new Promise<void>((resolve) => { onAbort = resolve; });
  const token = randomBytes(32).toString('hex');
  const server = await startStudentCompanionServer({
    port: 0, pairingToken, prover: statefulProver().prover,
    async approvePairing(_origin, _match, signal) {
      onPrompt();
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      onAbort();
      return true;
    },
  });
  t.after(() => server.close());
  const { approvalInstanceId: instanceId } = await (await fetch(server.url + '/health')).json();
  const pair = (signal?: AbortSignal) => fetch(server.url + '/v1/pair', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, signal,
    body: JSON.stringify({ instanceId, challenge: createHash('sha256').update(token).digest('hex') }),
  });
  const controller = new AbortController();
  const first = pair(controller.signal);
  await pending;
  assert.equal((await pair()).status, 429);
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  await aborted;
  const blocked = await fetch(server.url + '/v1/permits/claim', {
    method: 'POST', headers: { origin, 'x-portkey-companion-token': token }, body: '{}',
  });
  assert.equal(blocked.status, 401);
});
