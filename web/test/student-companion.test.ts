import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PurchasePermitV1 } from "../../packages/shared-types/purchase-permit.ts";
import { StudentCompanionError, startStudentCompanionServer } from "../../contracts/midnight/src/student-companion-http.ts";
import {
  assertLoopbackCompanionUrl,
  resolveStudentPurchasePermit,
  clearCompanionPairing,
  StudentCompanionActionError,
  StudentCompanionPairingRequiredError,
} from "../src/lib/student-companion-client.ts";
import { getOrCreateStudentIdentityForVerification } from "../src/lib/student-identity.ts";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

const sourceGenesisHash = "a1".repeat(32);
const sourceContractAddress = "b2".repeat(32);
const buyerPkh = "ab".repeat(28);
const otherBuyerPkh = "cd".repeat(28);
const eventId = randomUUID();
const tierId = randomUUID();
const otherTierId = randomUUID();
const source = { sourceNetwork: "undeployed1", sourceGenesisHash, sourceContractAddress };

function emptyRegistry(consumedPermits: string[] = []) {
  return {
    eventId,
    sourceGenesisHash,
    sourceContractAddress,
    relayVerificationKey: "e5".repeat(32),
    organizerPkh: "f6".repeat(28),
    maxResaleBps: 10500,
    royaltyBps: 500,
    tiers: [{ tierId, priceLovelace: 5_000_000, supply: 50, sold: 0, studentOnly: true }],
    consumedPermits,
  };
}

test("companion client rejects non-loopback hosts, automates proving, recovers across refresh, and blocks duplicates", async (t) => {
  assert.throws(() => assertLoopbackCompanionUrl("https://evil.example:16301"), /127\.0\.0\.1/);
  assert.throws(() => assertLoopbackCompanionUrl("http://localhost:16301"), /127\.0\.0\.1/);

  const permits = new Map<string, PurchasePermitV1>();
  const claimedKeys = new Set<string>();
  let claimCalls = 0;
  let accepted = false;
  let prompt = "";
  let promptCount = 0;
  const sessionStorage = new MemoryStorage();
  const approval = {
    sessionStorage,
    signal: new AbortController().signal,
    onPrompt: (match: string) => { prompt = match; },
    onApproved: async () => { assert.equal(accepted, true); },
  };
  const companion = await startStudentCompanionServer({
    port: 0,
    pairingToken: "t0k3n-secret-pairing-value-with-32-chars",
    allowedOrigins: ["http://localhost:3000"],
    async approvePairing(origin, match) {
      assert.equal(origin, "http://localhost:3000");
      assert.match(match, /^[A-F0-9]{6}$/);
      assert.equal(match, prompt);
      promptCount++;
      return accepted;
    },
    prover: {
      proofServerUrl: "http://127.0.0.1:16300",
      configured: true,
      async locate(input) {
        const permit = permits.get(input.permitId);
        return permit
          ? { state: "finalized", permit, finalizedBlock: { height: 77, hash: "88".repeat(32) } }
          : { state: "not_found", finalizedBlock: { height: 77, hash: "88".repeat(32) } };
      },
      async claim(input) {
        claimCalls++;
        const key = `${input.eventId}:${Buffer.from(input.secret).toString("hex")}`;
        const { locatePurchasePermitHex } = await import("../../packages/sdk/student-identity.ts");
        const permitId = locatePurchasePermitHex(
          input.sourceContractAddress,
          { eventId: input.eventId, tierId: input.tierId, buyerPaymentKeyHash: input.buyerPaymentKeyHash },
          input.secret,
        );
        if (claimedKeys.has(key) && !permits.has(permitId)) {
          throw new StudentCompanionError(409, "EVENT_ALREADY_CLAIMED", "Event already claimed");
        }
        claimedKeys.add(key);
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
          state: "finalized",
          permitId,
          permit,
          finalizedBlock: { height: 78, hash: "99".repeat(32) },
          recovered: false,
        };
      },
    },
  });
  t.after(() => companion.close());

  const originFetch: typeof fetch = (input, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    const headers = new Headers(init?.headers);
    if (String(input).endsWith("/v1/pair")) {
      assert.deepEqual(Object.keys(JSON.parse(String(init?.body))).sort(), ["challenge", "instanceId"]);
      assert.equal(headers.has("X-Portkey-Companion-Token"), false);
    }
    headers.set("Origin", "http://localhost:3000");
    return fetch(input, { ...init, headers });
  };

  const storage = new MemoryStorage();
  const identity = getOrCreateStudentIdentityForVerification(storage, {
    accountId: "student-1",
    credential: { state: "unverified" },
  });

  const localConnection = { approval, fetchFn: originFetch, companionUrlOverride: companion.url };
  // 1. Denial must not persist a grant, write a pending permit, or send a secret.
  await assert.rejects(
    resolveStudentPurchasePermit({
      accountId: "student-1",
      identity,
      source,
      registry: emptyRegistry(),
      eventId,
      tierId,
      buyerPaymentKeyHash: buyerPkh,
      storage,
      probeRelayPermitFinalized: async () => false,
      ...localConnection,
    }),
    (err: unknown) => err instanceof StudentCompanionPairingRequiredError && err.reason === "declined",
  );

  assert.equal(claimCalls, 0);
  assert.equal(sessionStorage.length, 0);
  assert.equal(storage.length, 1);

  // 2. The same checkout action requests approval and then proves, without a pasted secret.
  accepted = true;
  const phases: string[] = [];
  const first = await resolveStudentPurchasePermit({
    accountId: "student-1",
    identity,
    source,
    registry: emptyRegistry(),
    eventId,
    tierId,
    buyerPaymentKeyHash: buyerPkh,
    storage,
    probeRelayPermitFinalized: async () => false,
    ...localConnection,
    onPhase: (phase) => phases.push(phase),
  });
  assert.deepEqual(phases, ["generating_proof", "confirming_permit"]);
  assert.equal(first.recovered, false);
  assert.equal(claimCalls, 1);

  // 3. After page refresh, same wallet + tier recovers immediately from relay probe without calling companion claim again.
  const recoveredFromRelay = await resolveStudentPurchasePermit({
    accountId: "student-1",
    identity,
    source,
    registry: emptyRegistry(),
    eventId,
    tierId,
    buyerPaymentKeyHash: buyerPkh,
    storage,
    probeRelayPermitFinalized: async (id) => id === first.permitId,
    ...localConnection,
  });
  assert.equal(recoveredFromRelay.recovered, true);
  assert.equal(recoveredFromRelay.permitId, first.permitId);
  assert.equal(claimCalls, 1);

  // 4. Changing wallet or tier on an already-bound event surfaces explicit binding/duplicate error rather than re-proving silently.
  await assert.rejects(
    resolveStudentPurchasePermit({
      accountId: "student-1",
      identity,
      source,
      registry: emptyRegistry(),
      eventId,
      tierId: otherTierId,
      buyerPaymentKeyHash: otherBuyerPkh,
      storage,
      probeRelayPermitFinalized: async () => false,
      ...localConnection,
    }),
    /already bound to wallet/,
  );

  // 5. Even with cleared browser permit cache, companion/nullifier rejects repeated student claim on same event.
  const freshBrowserStorage = new MemoryStorage();
  assert.equal(promptCount, 2);
  assert.equal(sessionStorage.length, 1);
  assert.equal(storage.getItem("portkey:student-companion:v1"), null);
  await assert.rejects(
    resolveStudentPurchasePermit({
      accountId: "student-1",
      identity,
      source,
      registry: emptyRegistry(),
      eventId,
      tierId: otherTierId,
      buyerPaymentKeyHash: otherBuyerPkh,
      storage: freshBrowserStorage,
      probeRelayPermitFinalized: async () => false,
      ...localConnection,
    }),
    (err: unknown) => err instanceof StudentCompanionActionError && err.code === "EVENT_ALREADY_CLAIMED",
  );
  assert.equal(promptCount, 2, "same tab can reuse approval");
  clearCompanionPairing(sessionStorage);
  assert.equal(sessionStorage.length, 0);
});

test("approval fails closed for offline, outdated, mismatched and cancelled companion responses", async () => {
  const storage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const identity = getOrCreateStudentIdentityForVerification(storage, {
    accountId: "student", credential: { state: "unverified" },
  });
  const instanceId = "a1".repeat(32);
  const health = {
    status: "ok", service: "portkey-student-companion", version: 1, configured: true, originAllowed: true,
    approvalInstanceId: instanceId,
  };
  let requests = 0;
  for (const scenario of ["offline", "legacy", "unconfigured", "mismatch", "too long", "aborted", "wallet changed"]) {
    const controller = new AbortController();
    const fetchFn: typeof fetch = async (url, init) => {
      if (String(url).endsWith("/health")) {
        if (scenario === "offline") throw new Error("offline");
        if (scenario === "legacy") return Response.json({ ...health, approvalInstanceId: undefined });
        return Response.json({ ...health, configured: scenario !== "unconfigured" });
      }
      if (!String(url).endsWith("/v1/pair")) {
        requests++;
        throw new Error("must not send credentials");
      }
      const { challenge } = JSON.parse(String(init?.body));
      if (scenario === "aborted") controller.abort();
      return Response.json({
        challenge, instanceId: scenario === "mismatch" ? "ff".repeat(32) : instanceId,
        validForMs: scenario === "too long" ? 3_600_001 : 3_600_000,
      });
    };
    const operation = resolveStudentPurchasePermit({
      accountId: "student", identity, source, registry: emptyRegistry(), eventId, tierId,
      buyerPaymentKeyHash: buyerPkh, storage, probeRelayPermitFinalized: async () => false, fetchFn,
      approval: {
        sessionStorage, signal: controller.signal, onPrompt() {},
        async onApproved() { throw new Error("Wallet changed"); },
      },
    });
    await assert.rejects(operation, (error: unknown) => {
      if (scenario === "aborted") return error instanceof Error && error.name === "AbortError";
      if (scenario === "wallet changed") return error instanceof Error && error.message === "Wallet changed";
      return error instanceof StudentCompanionPairingRequiredError &&
        error.reason === (scenario === "offline" ? "offline" : "unavailable");
    });
    assert.equal(sessionStorage.length, 0);
    assert.equal(storage.length, 1);
  }
  assert.equal(requests, 0);
});

test("changing account, expiration, and companion restart each require fresh approval before proving", async (t) => {
  const storage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let instanceId = "a1".repeat(32);
  let prompts = 0;
  let claims = 0;
  const fetchFn: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/health")) {
      return Response.json({ status: "ok", service: "portkey-student-companion", version: 1,
        configured: true, originAllowed: true, approvalInstanceId: instanceId });
    }
    if (String(url).endsWith("/v1/pair")) {
      prompts++;
      return Response.json({ ...JSON.parse(String(init?.body)), validForMs: 3_600_000 });
    }
    claims++;
    return Response.json({ error: { code: "PROOF_SERVER_UNAVAILABLE" } }, { status: 503 });
  };
  const attempt = async (accountId: string) => {
    const identity = getOrCreateStudentIdentityForVerification(storage, {
      accountId, credential: { state: "unverified" },
    });
    await assert.rejects(resolveStudentPurchasePermit({
      accountId, identity, source, registry: emptyRegistry(), eventId: randomUUID(), tierId,
      buyerPaymentKeyHash: buyerPkh, storage, probeRelayPermitFinalized: async () => false, fetchFn,
      approval: {
        sessionStorage, signal: new AbortController().signal, onPrompt() {}, async onApproved() {},
      },
    }), (err) => err instanceof StudentCompanionActionError && err.code === "PROOF_SERVER_UNAVAILABLE");
  };
  await attempt("one");
  await attempt("one");
  assert.equal(prompts, 1);
  await attempt("two");
  assert.equal(prompts, 2);
  now += 3_600_000;
  await attempt("two");
  assert.equal(prompts, 3);
  instanceId = "ab".repeat(32);
  await attempt("two");
  assert.equal(prompts, 4);
  assert.equal(claims, 5);
});
