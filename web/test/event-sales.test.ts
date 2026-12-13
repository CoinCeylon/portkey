import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardanoRegistryView } from "../src/lib/api.ts";
import { eventSales } from "../src/lib/cardano/event-sales.ts";

const policy = "ab".repeat(28);
const organizerPkh = "56".repeat(28);
const event = {
  id: "test-event", fromApi: true, settingsFrozen: true,
  tiers: [
    { id: "student", name: "Student", priceLovelace: 3_000_000, priceLkr: 600, supply: 150, sold: 0, studentOnly: true },
    { id: "general", name: "General", priceLovelace: 4_000_000, priceLkr: 800, supply: 50, sold: 0, studentOnly: false },
  ],
};
const registry: CardanoRegistryView = {
  eventId: event.id, state: "confirmed", registered: true, txHash: "aa".repeat(32),
  local: { policyId: policy, organizerPkh, organizerAddressHex: null, scriptAddress: "script",
    createdAt: 0, txHash: "aa".repeat(32), explorerUrl: "" },
  onChain: { txHash: "bc".repeat(32), outputIndex: 0, lovelace: "4000000", beaconUnit: policy + "ef".repeat(32),
    datum: { eventId: event.id, organizerPkh, sourceGenesisHash: "", sourceContractAddress: "",
      relayVerificationKey: "", maxResaleBps: 10500, royaltyBps: 500, consumedPermits: [],
      tiers: event.tiers.map(t => ({ ...t, tierId: t.id, sold: t.studentOnly ? 1 : 0 })).reverse() } },
};

test("confirmed primary sales use registry counts by tier ID independently of wallet and local placeholders", () => {
  const sales = eventSales(event, registry, policy);
  assert.equal(sales?.sold, 1);
  assert.equal(sales?.revenueLkr, 600);
  assert.deepEqual(sales?.tiers.map(t => t.sold), [1, 0]);
  assert.equal(event.tiers[0].sold, 0);
  const updated = structuredClone(registry);
  updated.onChain!.datum.tiers[0].sold = 2;
  assert.equal(eventSales(event, updated, policy)?.revenueLkr, 2200);
  assert.equal(eventSales({ ...event, settingsFrozen: false }, null, policy)?.sold, 0);
});

test("missing, pending, conflicting or mismatched registry evidence never becomes zero revenue", () => {
  assert.equal(eventSales(event, null, policy), null);
  assert.equal(eventSales(event, registry, "ff".repeat(28)), null);
  for (const state of ["conflict", "submitted", "uncertain", "unavailable"] as const) {
    assert.equal(eventSales(event, { ...registry, state }, policy), null);
  }
  for (const change of [{ sold: -1 }, { sold: 51 }, { sold: 0.1 }, { priceLovelace: 1 }, { tierId: "student" }]) {
    const mismatched = structuredClone(registry);
    Object.assign(mismatched.onChain!.datum.tiers[0], change);
    assert.equal(eventSales(event, mismatched, policy), null);
  }
  assert.equal(eventSales({ ...event, id: "different" }, registry, policy), null);
});
