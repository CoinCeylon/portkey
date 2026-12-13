import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PurchasePermitV1 } from "../../packages/shared-types/purchase-permit.ts";
import { StudentCompanionError, startStudentCompanionServer } from "../../contracts/midnight/src/student-companion-http.ts";
import {
  assertLoopbackCompanionUrl,
  resolveStudentPurchasePermit,
  saveCompanionPairing,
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
  const companion = await startStudentCompanionServer({
    port: 0,
    pairingToken: "t0k3n-secret-pairing-value-with-32-chars",
    allowedOrigins: ["http://localhost:3000"],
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
    const headers = new Headers(init?.headers);
    headers.set("Origin", "http://localhost:3000");
    return fetch(input, { ...init, headers });
  };

  const storage = new MemoryStorage();
  const identity = getOrCreateStudentIdentityForVerification(storage, {
    accountId: "student-1",
    credential: { state: "unverified" },
  });

  // 1. Unpaired checkout raises explicit pairing requirement.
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
      fetchFn: originFetch,
      companionUrlOverride: companion.url,
    }),
    (err: unknown) => err instanceof StudentCompanionPairingRequiredError && err.reason === "unpaired",
  );

  // 2. Pair and resolve automatically through generating_proof -> confirming_permit.
  saveCompanionPairing(storage, { url: companion.url, token: "t0k3n-secret-pairing-value-with-32-chars" });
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
    fetchFn: originFetch,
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
    fetchFn: originFetch,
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
      fetchFn: originFetch,
    }),
    /already bound to wallet/,
  );

  // 5. Even with cleared browser permit cache, companion/nullifier rejects repeated student claim on same event.
  const freshBrowserStorage = new MemoryStorage();
  saveCompanionPairing(freshBrowserStorage, { url: companion.url, token: "t0k3n-secret-pairing-value-with-32-chars" });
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
      fetchFn: originFetch,
    }),
    (err: unknown) => err instanceof StudentCompanionActionError && err.code === "EVENT_ALREADY_CLAIMED",
  );
});
