import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { test, type TestContext } from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { startStudentCompanionServer, StudentCompanionError } from '../../../contracts/midnight/src/student-companion-http.ts';
import { encodePurchaseAuthorization } from '../../../packages/sdk/purchase-permit.ts';
import {
  bytesToLowerHex,
  deriveStudentCommitmentHex,
  generateStudentSecret,
  locatePurchasePermitHex,
} from '../../../packages/sdk/student-identity.ts';
import { PURCHASE_PERMIT_VERSION, type PurchasePermitV1 } from '../../../packages/shared-types/purchase-permit.ts';
import { createApp } from '../src/app.ts';
import { openDatabase } from '../src/db.ts';
import { createEventRegistration } from '../src/event-registration.ts';
import type { LogEntry } from '../src/http.ts';
import type { Mailer, OtpPurpose } from '../src/mail.ts';
import { createPurchaseRelay } from '../src/purchase-relay.ts';
import { relayVerificationKey } from '../src/purchase-relay-key.ts';
import { purchaseDeployment } from '../src/purchase-route.ts';
import { createStudentIssuance, type StudentIssuer } from '../src/student-issuance.ts';
import { finalizedBlock, fixtureTime, route } from './support/relay-fixture.ts';
import { syntheticWallet } from './support/wallet-proof-fixture.ts';

test('automated student credential issuance + paired companion permit claim + relay authorization never exposes private secrets', async (t: TestContext) => {
  const origin = 'http://localhost:3000';
  const source = {
    sourceNetwork: 'undeployed1' as const,
    sourceGenesisHash: route.sourceGenesisHash,
    sourceContractAddress: route.sourceContractAddress,
  };
  const signingKey = generateKeyPairSync('ed25519').privateKey;
  const verificationKey = relayVerificationKey(signingKey);
  const destinationPolicyId = 'a2'.repeat(28);
  const destinationGenesisHash = 'a1'.repeat(32);
  const managedRoute = { ...route, destinationGenesisHash, destinationPolicyId };
  const deployment = purchaseDeployment(source);

  const db = openDatabase(':memory:');
  const otpCodes = new Map<string, string>();
  const backendLogs: LogEntry[] = [];
  const backendTraffic: string[] = [];
  let currentTime = fixtureTime;

  const registeredCommitments = new Set<string>();
  const eventConsumedNullifiers = new Set<string>();
  const finalizedPermits = new Map<string, PurchasePermitV1>();
  let midnightHeight = finalizedBlock.height;

  const mailer: Mailer = {
    async sendOtp(email, code, purpose: OtpPurpose = 'login') {
      otpCodes.set(`${purpose}:${email}`, code);
    },
    async sendInvitation() {
      throw new Error('Unexpected email');
    },
  };

  const relay = createPurchaseRelay({
    db,
    route: managedRoute,
    signingKey,
    ttlMs: 900_000,
    now: () => fixtureTime,
    readFinalizedPermit: async (permitId) => ({
      permit: finalizedPermits.get(permitId),
      block: { height: midnightHeight, hash: finalizedBlock.hash },
    }),
  });

  const app = createApp({
    db,
    mailer,
    frontendOrigin: origin,
    secureCookies: false,
    authKey: randomBytes(32),
    now: () => currentTime,
    studentEligibility: {
      domains: ['students.example.test'],
      emailKey: randomBytes(32),
      deployment,
    },
    purchases: { source, relay },
    log: (entry) => backendLogs.push(entry),
  });

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => {
      backendTraffic.push(JSON.stringify({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    app(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const apiBase = `http://127.0.0.1:${addr.port}/api/v1`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    db.close();
  });

  async function apiCall<T>(
    method: string,
    path: string,
    session?: { cookie: string; csrf: string },
    body?: object,
  ) {
    const headers = new Headers({ Origin: origin });
    if (body) headers.set('Content-Type', 'application/json');
    if (session) {
      headers.set('Cookie', session.cookie);
      headers.set('X-CSRF-Token', session.csrf);
    }
    const res = await fetch(`${apiBase}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, headers: res.headers, data: (await res.json()) as T };
  }

  async function signIn(email: string) {
    assert.equal((await apiCall('POST', '/auth/otp/request', undefined, { email })).status, 202);
    const code = otpCodes.get(`login:${email}`);
    assert.ok(code);
    const res = await apiCall<{ account: { id: string }; csrfToken: string }>(
      'POST',
      '/auth/otp/verify',
      undefined,
      { email, code },
    );
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie')?.split(';', 1)[0];
    assert.ok(cookie);
    return { accountId: res.data.account.id, cookie, csrf: res.data.csrfToken };
  }

  // 1. Organiser registers event + student tier + route on backend.
  const owner = await signIn('organiser@example.test');
  await apiCall('PUT', '/organiser/profile', owner, { displayName: 'Campus Nights' });
  const created = await apiCall<{ id: string; tiers: { id: string; studentOnly: boolean }[] }>(
    'POST',
    '/events',
    owner,
    {
      title: 'Automated Student Night',
      description: 'Automation E2E test',
      venue: 'Auditorium',
      city: 'Colombo',
      category: 'Campus',
      timeZone: 'UTC',
      startsAt: '2027-02-01T18:00:00Z',
      endsAt: '2027-02-01T22:00:00Z',
      resaleCapBps: 10500,
      royaltyBps: 500,
      tiers: [{ name: 'Student Pass', priceLovelace: 5_000_000, supply: 50, studentOnly: true }],
    },
  );
  assert.equal(created.status, 201);
  const eventId = created.data.id;
  const studentTierId = created.data.tiers[0].id;
  await apiCall('PATCH', `/events/${eventId}`, owner, { visibility: 'listed' });
  await apiCall('POST', `/events/${eventId}/chain-registration`, owner, {});
  const registration = createEventRegistration(db, source);
  await registration.register(eventId, {
    async inspect() {
      return {
        block: finalizedBlock,
        eventRegistered: true,
        tiers: new Map([[studentTierId, true]]),
      };
    },
    async submit() {
      return 'e0'.repeat(32);
    },
  });
  registration.pinRoute(eventId, { ...managedRoute, verificationKey });

  // 2. Start local student companion server bound to loopback 127.0.0.1.
  const pairingToken = 'companion-e2e-pairing-token-0001';
  const browserToken = randomBytes(32).toString('hex');
  const challenge = createHash('sha256').update(browserToken).digest('hex');
  const companion = await startStudentCompanionServer({
    port: 0,
    pairingToken,
    allowedOrigins: [origin],
    async approvePairing(site, match) {
      return site === origin && match === challenge.slice(0, 6).toUpperCase();
    },
    prover: {
      proofServerUrl: 'http://127.0.0.1:16300',
      configured: true,
      async locate(input) {
        const permit = finalizedPermits.get(input.permitId);
        return permit
          ? { state: 'finalized', permit, finalizedBlock: { height: midnightHeight, hash: finalizedBlock.hash } }
          : { state: 'not_found', finalizedBlock: { height: midnightHeight, hash: finalizedBlock.hash } };
      },
      async claim(input) {
        const commitment = deriveStudentCommitmentHex(input.secret);
        if (!registeredCommitments.has(commitment)) {
          throw new StudentCompanionError(409, 'CREDENTIAL_NOT_REGISTERED', 'Credential not registered');
        }
        const nullifierKey = `${input.eventId}:${Buffer.from(input.secret).toString('hex')}`;
        if (eventConsumedNullifiers.has(nullifierKey)) {
          throw new StudentCompanionError(409, 'EVENT_ALREADY_CLAIMED', 'Event already claimed');
        }
        const permitId = locatePurchasePermitHex(
          input.sourceContractAddress,
          { eventId: input.eventId, tierId: input.tierId, buyerPaymentKeyHash: input.buyerPaymentKeyHash },
          input.secret,
        );
        eventConsumedNullifiers.add(nullifierKey);
        midnightHeight++;
        const permit: PurchasePermitV1 = {
          protocolVersion: PURCHASE_PERMIT_VERSION,
          sourceGenesisHash: input.sourceGenesisHash,
          sourceContractAddress: input.sourceContractAddress,
          permitId,
          eventId: input.eventId,
          tierId: input.tierId,
          buyerPaymentKeyHash: input.buyerPaymentKeyHash,
          quantity: 1,
        };
        finalizedPermits.set(permitId, permit);
        return {
          state: 'finalized',
          permitId,
          permit,
          finalizedBlock: { height: midnightHeight, hash: finalizedBlock.hash },
          recovered: false,
        };
      },
    },
  });
  t.after(() => companion.close());

  // 3. Student verifies university email with automatically generated 32-byte secret & commitment.
  const student = await signIn('student-auto@example.test');
  const secretBytes = generateStudentSecret();
  const secretHex = bytesToLowerHex(secretBytes);
  const commitmentHex = deriveStudentCommitmentHex(secretBytes);
  const secretMarkers = [
    secretHex,
    Buffer.from(secretBytes).toString('base64'),
    JSON.stringify([...secretBytes]),
  ];

  assert.equal(
    (await apiCall('POST', '/students/verification/request', student, {
      email: 'undergrad@students.example.test',
      commitment: commitmentHex,
    })).status,
    202,
  );
  const studentOtp = otpCodes.get('student_eligibility:undergrad@students.example.test');
  assert.ok(studentOtp);
  assert.equal(
    (await apiCall('POST', '/students/verification/verify', student, {
      email: 'undergrad@students.example.test',
      commitment: commitmentHex,
      code: studentOtp,
    })).status,
    202,
  );

  const issuer: StudentIssuer = {
    deployment,
    async submit(submittedCommitment) {
      registeredCommitments.add(submittedCommitment);
      return 'c9'.repeat(32);
    },
    async inspect(checkedCommitment) {
      return {
        block: finalizedBlock,
        registered: registeredCommitments.has(checkedCommitment),
        full: false,
      };
    },
  };
  const worker = createStudentIssuance(db, issuer, () => currentTime);
  assert.equal(await worker.processOne(), true);
  currentTime += 60_000;
  assert.equal(await worker.processOne(), true);

  const credentialStatus = await apiCall<{ state: string; deployment: string }>('GET', '/students/credential', student);
  assert.equal(credentialStatus.data.state, 'confirmed');
  assert.equal(credentialStatus.data.deployment, deployment);

  // 4. Companion generates permit automatically and backend relay issues verifiable 258-byte authorization.
  const health = await (await fetch(`${companion.url}/health`, { headers: { origin } })).json();
  const approval = await fetch(`${companion.url}/v1/pair`, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ instanceId: health.approvalInstanceId, challenge }),
  });
  assert.equal(approval.status, 200);
  assert.equal((await approval.json()).challenge, challenge);
  const buyerWallet = syntheticWallet('Automated Student Buyer');
  const claimRes = await fetch(`${companion.url}/v1/permits/claim`, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'X-Portkey-Companion-Token': browserToken,
    },
    body: JSON.stringify({
      studentSecretHex: secretHex,
      sourceNetwork: source.sourceNetwork,
      sourceGenesisHash: source.sourceGenesisHash,
      sourceContractAddress: source.sourceContractAddress,
      eventId,
      tierId: studentTierId,
      buyerPaymentKeyHash: buyerWallet.paymentKeyHash,
    }),
  });
  assert.equal(claimRes.status, 200);
  const claimData = (await claimRes.json()) as { state: string; permitId: string };
  assert.equal(claimData.state, 'finalized');

  const challengeRes = await apiCall<{
    challengeId: string;
    addressHex: string;
    payloadHex: string;
    expiresAtUnixMs: number;
  }>(
    'POST',
    `/events/${eventId}/tiers/${studentTierId}/purchase-authorizations/challenge`,
    student,
    { permitId: claimData.permitId, addressHex: buyerWallet.addressHex },
  );
  assert.equal(challengeRes.status, 200);
  const walletProof = buyerWallet.signChallenge(challengeRes.data);
  const authRes = await apiCall<{
    state: 'authorized';
    verificationKey: string;
    signature: string;
    authorization: {
      protocolVersion: 1;
      sourceGenesisHash: string;
      sourceContractAddress: string;
      permitId: string;
      eventId: string;
      tierId: string;
      buyerPaymentKeyHash: string;
      quantity: 1;
      destinationGenesisHash: string;
      destinationPolicyId: string;
      expiresAtUnixMs: string;
    };
  }>(
    'POST',
    `/events/${eventId}/tiers/${studentTierId}/purchase-authorizations`,
    student,
    { permitId: claimData.permitId, ...walletProof },
  );
  assert.equal(authRes.status, 200);
  assert.equal(authRes.data.state, 'authorized');
  assert.equal(authRes.data.verificationKey, verificationKey);
  const message = encodePurchaseAuthorization({
    ...authRes.data.authorization,
    expiresAtUnixMs: BigInt(authRes.data.authorization.expiresAtUnixMs),
  });
  assert.equal(
    ed25519.verify(hexToBytes(authRes.data.signature), message, hexToBytes(verificationKey), { zip215: false }),
    true,
  );

  // 5. Repeated student purchase attempt for the same event with another wallet is rejected.
  const secondBuyer = syntheticWallet('Second Wallet Attempt');
  const repeatedRes = await fetch(`${companion.url}/v1/permits/claim`, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'X-Portkey-Companion-Token': browserToken,
    },
    body: JSON.stringify({
      studentSecretHex: secretHex,
      sourceNetwork: source.sourceNetwork,
      sourceGenesisHash: source.sourceGenesisHash,
      sourceContractAddress: source.sourceContractAddress,
      eventId,
      tierId: studentTierId,
      buyerPaymentKeyHash: secondBuyer.paymentKeyHash,
    }),
  });
  assert.equal(repeatedRes.status, 409);
  const repeatedErr = (await repeatedRes.json()) as { error: { code: string } };
  assert.equal(repeatedErr.error.code, 'EVENT_ALREADY_CLAIMED');

  // 6. Strict audit: private student secret never appeared in backend network requests or logs.
  const allBackendTraffic = backendTraffic.join('\n');
  const allBackendLogs = JSON.stringify(backendLogs);
  for (const marker of [...secretMarkers, pairingToken, browserToken, challenge]) {
    assert.equal(allBackendTraffic.includes(marker), false, 'Private student data leaked in backend HTTP request');
    assert.equal(allBackendLogs.includes(marker), false, 'Private student data leaked in backend logs');
  }
});
