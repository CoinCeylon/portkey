import assert from "node:assert/strict";
import { test } from "node:test";
import permit from "../../tests/purchase-permit-v1.fixture.json" with { type: "json" };
import vector from "../../tests/purchase-authorization-v1.fixture.json" with { type: "json" };
import { authorizePurchaseApi, recoverPurchaseApi, requestPurchaseChallengeApi, setCsrfToken, type AuthorizedPurchase } from "../src/lib/api.ts";
import { obtainPurchaseAuthorization, pollPurchase, verifyPurchaseAuthorization, type ExpectedPurchase } from "../src/lib/cardano/purchase-authorization.ts";

const authorization = { ...permit.authorization, protocolVersion: 1, quantity: 1 } as const;
const expected: ExpectedPurchase = {
  eventId: authorization.eventId, tierId: authorization.tierId, permitId: authorization.permitId,
  quantity: 1, buyerPaymentKeyHash: authorization.buyerPaymentKeyHash,
  sourceGenesisHash: authorization.sourceGenesisHash, sourceContractAddress: authorization.sourceContractAddress,
  destinationGenesisHash: authorization.destinationGenesisHash, destinationPolicyId: authorization.destinationPolicyId,
  verificationKey: vector.verificationKey,
};
const envelope: AuthorizedPurchase = {
  state: "authorized", authorization, verificationKey: vector.verificationKey,
  signature: vector.signature, finalizedBlock: { height: 104, hash: "3b".repeat(32) },
};
const now = 1799999970000;
const addressHex = "60" + authorization.buyerPaymentKeyHash;
const challenge = { addressHex, challengeId: "14".repeat(32), payloadHex: "0012ab", expiresAtUnixMs: now + 10_000 };
const { eventId, tierId, permitId } = expected;

test("purchase endpoints preserve challenge bytes, envelope names and string expiry", async (t) => {
  setCsrfToken("test-csrf");
  t.after(() => setCsrfToken(null));
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/challenge")) {
      assert.deepEqual(JSON.parse(String(init.body)), { permitId, addressHex });
      assert.equal(new Headers(init.headers).get("X-CSRF-Token"), "test-csrf");
      return Response.json(challenge);
    }
    return Response.json(envelope);
  });
  t.mock.method(Date, "now", () => now);
  const signed = await obtainPurchaseAuthorization(expected, addressHex, async (address, payload) => {
    assert.equal(address, challenge.addressHex);
    assert.equal(payload, challenge.payloadHex);
    return { signature: "a0", key: "b0" };
  });
  assert.deepEqual(signed, envelope);
  assert.equal(typeof signed.authorization.expiresAtUnixMs, "string");
  assert.deepEqual(JSON.parse(String(fetch.mock.calls[1].arguments[1]?.body)), {
    permitId, challengeId: challenge.challengeId, signature: "a0", key: "b0",
  });
});

test("pending HTTP 202 responses are distinguished from challenge and authorization success", async (t) => {
  t.mock.method(globalThis, "fetch", async (path: string) => Response.json({
    state: "pending", code: path.endsWith("/challenge") ? "PERMIT_NOT_FINALIZED" : "AUTHORIZATION_NOT_ISSUED",
  }, { status: 202, headers: { "Retry-After": "3" } }));
  assert.deepEqual(await requestPurchaseChallengeApi(eventId, tierId, permitId, addressHex),
    { state: "pending", code: "PERMIT_NOT_FINALIZED", retryAfterMs: 3000 });
  assert.deepEqual(await recoverPurchaseApi(eventId, tierId, permitId),
    { state: "pending", code: "AUTHORIZATION_NOT_ISSUED", retryAfterMs: 3000 });
});

test("polling backs off, respects Retry-After and exits within its deadline", async () => {
  let time = 0;
  let requests = 0;
  const waits: number[] = [];
  const options = { now: () => time, timeoutMs: 10_000, wait: async (ms: number) => { waits.push(ms); time += ms; } };
  const result = await pollPurchase(async () => {
    requests++;
    if (requests === 3) return { state: "ready", data: challenge };
    return { state: "pending", code: "PERMIT_NOT_FINALIZED", retryAfterMs: requests === 1 ? 3000 : 0 };
  }, options);
  assert.deepEqual(result, challenge);
  assert.deepEqual(waits, [3000, 2000]);
  await assert.rejects(pollPurchase(async () => ({
    state: "pending", code: "AUTHORIZATION_NOT_ISSUED", retryAfterMs: 11_000,
  }), options), { status: 202, code: "AUTHORIZATION_NOT_ISSUED" });
  assert.deepEqual(waits, [3000, 2000]);
});

test("purchase API preserves terminal expiry, rate-limit headers and permission errors", async (t) => {
  const replies = [
    Response.json({ state: "expired", code: "AUTHORIZATION_EXPIRED" }, { status: 410 }),
    Response.json({ error: { code: "PURCHASE_RATE_LIMITED" } }, { status: 429, headers: { "Retry-After": "9" } }),
    Response.json({ error: { code: "WALLET_PROOF_INVALID" } }, { status: 403 }),
    Response.json({ state: "authorized" }, { status: 202 }),
  ];
  t.mock.method(globalThis, "fetch", async () => replies.shift()!);
  await assert.rejects(recoverPurchaseApi(eventId, tierId, permitId), { status: 410, code: "AUTHORIZATION_EXPIRED" });
  await assert.rejects(requestPurchaseChallengeApi(eventId, tierId, permitId, addressHex), { status: 429, retryAfterSeconds: 9 });
  await assert.rejects(authorizePurchaseApi(eventId, tierId, { permitId, challengeId: challenge.challengeId, signature: "a0", key: "b0" }),
    { status: 403, code: "WALLET_PROOF_INVALID" });
  await assert.rejects(recoverPurchaseApi(eventId, tierId, permitId), { code: "INVALID_PURCHASE_RESPONSE" });
});

test("the configured key verifies the canonical 258-byte vector and every signed binding is checked", () => {
  assert.equal(verifyPurchaseAuthorization(envelope, expected, now), envelope);
  for (const key of Object.keys(expected) as (keyof ExpectedPurchase)[]) {
    assert.throws(() => verifyPurchaseAuthorization(envelope, { ...expected, [key]: "wrong" }, now), /does not match/);
  }
  assert.throws(() => verifyPurchaseAuthorization({ ...envelope, signature: "ab".repeat(64) }, expected, now));
  assert.throws(() => verifyPurchaseAuthorization({ ...envelope, authorization: { ...authorization, expiresAtUnixMs: "1800000000001" } }, expected, now));
  assert.throws(() => verifyPurchaseAuthorization(envelope, expected, Number(authorization.expiresAtUnixMs)), /expired/);
});
