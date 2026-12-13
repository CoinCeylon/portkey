import assert from "node:assert/strict";
import { test } from "node:test";
import type { EventRegistryData } from "../../packages/shared-types/cardano.ts";
import { ApiClientError, getStudentCredentialApi, type ChainRegistrationStatus, type PurchaseReadiness, type StudentCredentialStatus } from "../src/lib/api.ts";
import { obtainPurchaseAuthorization } from "../src/lib/cardano/purchase-authorization.ts";
import { confirmedStudentCredential, publicStudentValue, requireStudentPurchaseSource, waitForStudentCredential } from "../src/lib/cardano/student-purchase.ts";

const eventId = "481f1b08-f664-4507-bba5-35a107a7c6bf";
const tierId = "60a8418b-e10c-401e-a834-13fc6b77e527";
const source = { sourceNetwork: "undeployed1", sourceGenesisHash: "ac".repeat(32), sourceContractAddress: "be".repeat(32) };
const block = { height: 302, hash: "3a".repeat(32) };
const credential: StudentCredentialStatus = { state: "confirmed", confirmedBlockHeight: block.height,
  confirmedBlockHash: block.hash, deployment: `undeployed1:${source.sourceGenesisHash}:${source.sourceContractAddress}` };
const registry: EventRegistryData = {
  eventId, sourceGenesisHash: source.sourceGenesisHash, sourceContractAddress: source.sourceContractAddress,
  relayVerificationKey: "dd".repeat(32), organizerPkh: "12".repeat(28), maxResaleBps: 10500, royaltyBps: 250,
  tiers: [{ tierId, priceLovelace: 7_500_000, supply: 20, sold: 0, studentOnly: true }], consumedPermits: [],
};
const registration: ChainRegistrationStatus = { state: "registered", eventId, source, finalizedBlock: block };
const readiness: PurchaseReadiness = { eventId, tierId, studentOnly: true, registrationState: "registered", purchaseReady: true, reason: null };
const handoff = { eventId, tierId, readiness, registration, credential, registry };

test("student status preserves session expiry and service errors separately from an unverified account", async t => {
  let status = 401;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/v1/students/credential");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    return Response.json(status === 200 ? { state: "unverified" } : {
      error: { code: status === 401 ? "UNAUTHENTICATED" : "UNAVAILABLE" },
    }, { status });
  });
  for (status of [401, 503]) {
    await assert.rejects(getStudentCredentialApi(), err => err instanceof ApiClientError && err.status === status);
  }
  status = 200;
  assert.deepEqual(await getStudentCredentialApi(), { state: "unverified" });
});

test("CLI handoff uses the public commitment and permit ID for the registered tier and credential deployment", () => {
  assert.equal(publicStudentValue(` ${"43".repeat(32)} `, "commitment"), "43".repeat(32));
  assert.equal(publicStudentValue("54".repeat(32), "permit ID"), "54".repeat(32));
  assert.throws(() => publicStudentValue("/private/student.secret", "permit ID"), /public permit ID/);
  assert.deepEqual(requireStudentPurchaseSource(handoff), { source, deployment: credential.deployment });
  assert.throws(() => requireStudentPurchaseSource({ ...handoff, credential: { ...credential, deployment: "other" } }), /credential.*confirmed/);
  assert.throws(() => requireStudentPurchaseSource({ ...handoff, credential: {
    ...credential, deployment: `undeployed1:${source.sourceGenesisHash}:${"a9".repeat(32)}`,
  } }), /same finalized Midnight deployment/);
  assert.throws(() => requireStudentPurchaseSource({ ...handoff, registry: { ...registry, sourceGenesisHash: "91".repeat(32) } }),
    /same finalized Midnight deployment/);
  assert.throws(() => requireStudentPurchaseSource({ ...handoff, readiness: { ...readiness, purchaseReady: false } }), /not ready/);
});

test("credential polling keeps pending and submitted states pending and requires finalized evidence", async () => {
  const queued: StudentCredentialStatus = { ...credential, state: "pending_registration" };
  const submitted: StudentCredentialStatus = { ...credential, state: "submitted" };
  assert.equal(await waitForStudentCredential(queued, async () => submitted, async () => {}, 3), submitted);
  assert.equal(confirmedStudentCredential(queued), false);
  assert.equal(confirmedStudentCredential(submitted), false);
  assert.equal(confirmedStudentCredential({ state: "confirmed" }), false);
  assert.equal(confirmedStudentCredential(await waitForStudentCredential(queued, async () => credential, async () => {})), true);
  const failed: StudentCredentialStatus = { state: "retryable_failure" };
  assert.equal(await waitForStudentCredential(queued, async () => failed, async () => {}), failed);
  assert.equal(await waitForStudentCredential(queued, async () => null, async () => {}), null);
});

test("a CLI permit ID with no finalized claim cannot reach CIP-30 or relay authorization", async (t) => {
  requireStudentPurchaseSource(handoff);
  const permitId = publicStudentValue("41".repeat(32), "permit ID");
  const buyerPaymentKeyHash = "18".repeat(28);
  const addressHex = "60" + buyerPaymentKeyHash;
  const fetch = t.mock.method(globalThis, "fetch", async (path: string, request: RequestInit) => {
    assert.match(path, /\/purchase-authorizations\/challenge$/);
    assert.deepEqual(JSON.parse(String(request.body)), { permitId, addressHex });
    return Response.json({ state: "pending", code: "PERMIT_NOT_FINALIZED" }, { status: 202, headers: { "Retry-After": "120" } });
  });
  await assert.rejects(obtainPurchaseAuthorization({
    permitId, eventId, tierId, buyerPaymentKeyHash, quantity: 1, sourceGenesisHash: source.sourceGenesisHash,
    sourceContractAddress: source.sourceContractAddress, verificationKey: registry.relayVerificationKey,
    destinationGenesisHash: "2e".repeat(32), destinationPolicyId: "4e".repeat(28),
  }, addressHex, async () => assert.fail("A pending permit requested a signature")), { code: "PERMIT_NOT_FINALIZED" });
  assert.equal(fetch.mock.callCount(), 1);
});
