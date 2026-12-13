import assert from "node:assert/strict";
import { test } from "node:test";
import { CARDANO_PREPROD_GENESIS_HASH } from "../../packages/sdk/cardano/blueprint.ts";
import { requestRegistration, verifyRegistrationChallenge } from "../src/lib/cardano/event-registration.ts";
import { connectCip30Wallet } from "../src/lib/cardano/wallet.ts";

const eventId = "481f1b08-f664-4507-bba5-35a107a7c6bf";
const policyId = "7a".repeat(28);
const addressHex = "60" + "a6".repeat(28);
const config = { network: "preprod" as const, networkId: 0 as const, enabled: true, destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH,
  policyId, scriptAddress: null, relayerPkh: null, explorerBaseUrl: "", referenceRateLkrPerAda: 0 };
const challengeId = "76".repeat(32);
const expiresAtUnixMs = Date.now() + 100_000;
const payload = { domain: "portkey:wallet-challenge", version: 1, nonce: challengeId, addressHex, paymentKeyHash: addressHex.slice(2),
  context: { policyId, eventId, settingsHash: "bf".repeat(32) }, purpose: "organizer-event-registration",
  expiresAtUnixMs, destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH };
const challenge = (changes = {}) => ({ addressHex, challengeId, expiresAtUnixMs,
  payloadHex: Buffer.from(JSON.stringify({ ...payload, ...changes })).toString("hex") });

test("organizer consent rejects stale, cross-purpose, wrong-wallet, event and route challenges", () => {
  verifyRegistrationChallenge(challenge(), addressHex, eventId, policyId);
  for (const change of [{ purpose: "purchase-authorization" }, { nonce: "00" }, { addressHex: "60" },
    { destinationGenesisHash: "ba".repeat(32) }, { context: { ...payload.context, eventId: "other" } },
    { context: { ...payload.context, policyId: "aa".repeat(28) } }]) {
    assert.throws(() => verifyRegistrationChallenge(challenge(change), addressHex, eventId, policyId));
  }
  assert.throws(() => verifyRegistrationChallenge(challenge(), addressHex, eventId, policyId, expiresAtUnixMs));
});

test("one organizer request passes only the wallet proof to the backend, and preview wallets cannot request it", async t => {
  const preview = await connectCip30Wallet("lace");
  await assert.rejects(requestRegistration(eventId, preview, config), /live Cardano/);
  const wallet = { ...preview, networkId: 0, isLive: true, wrongNetwork: false, pkh: addressHex.slice(2), addressHex };
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  let signatures = 0;
  const api = { async getNetworkId() { return 0; }, async getChangeAddress() { return addressHex; },
    async signData(address: string, message: string) {
      assert.equal(address, addressHex);
      assert.equal(message, challenge().payloadHex);
      signatures++;
      return { signature: "80", key: "81" };
    } };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { cardano: { lace: { enable: async () => api } } } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "window", original); else Reflect.deleteProperty(globalThis, "window"); });
  const post = t.mock.method(globalThis, "fetch", async (url: string, init: { method: string; body: string }) => {
    const path = "/api/v1/events/" + eventId + "/registration";
    assert.equal(init.method, "POST");
    if (url === path + "/challenge") {
      assert.deepEqual(JSON.parse(init.body), { addressHex });
      return Response.json(challenge());
    }
    assert.equal(url, path);
    assert.deepEqual(JSON.parse(init.body), { challengeId, signature: "80", key: "81" });
    return Response.json({ eventId, phase: "requested" }, { status: 202 });
  });
  assert.equal((await requestRegistration(eventId, wallet, config)).phase, "requested");
  assert.equal(signatures, 1);
  assert.equal(post.mock.callCount(), 2);
});
