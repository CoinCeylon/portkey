import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { decodeGateQr, encodeGateQrSigningBytes, GATE_QR_SLOT_MS } from "../../packages/sdk/gate-qr.ts";
import type { CardanoPublicConfig } from "../../packages/shared-types/cardano.ts";
import type { GateSessionInfo } from "../../packages/shared-types/gate-session.ts";
import { revokeGateSessionApi, setCsrfToken } from "../src/lib/api.ts";
import { activateGateSession, admissionTicket, clearLegacyGateKeys, copyGateQr, gateAdmissionNotice, gateClock, renderGateQr, verifyActiveGateSession } from "../src/lib/cardano/gate-session.ts";
import type { ConnectedCardanoWallet } from "../src/lib/cardano/wallet.ts";
import type { Pass } from "../src/lib/data.ts";

const start = 1_800_000_000_000;
const eventId = "3424e5ee-56a5-4af8-97df-2a7fc09bd914";
const tierId = "5d57d227-fcd1-413d-b28b-be27a1242984";
const pkh = "a9".repeat(28);
const addressHex = "60" + pkh;
const config: CardanoPublicConfig = {
  enabled: true, network: "preprod", networkId: 0, policyId: "58".repeat(28), scriptAddress: "fixture",
  relayerPkh: "71".repeat(28), destinationGenesisHash: "162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86",
  explorerBaseUrl: "https://preprod.cexplorer.io", referenceRateLkrPerAda: 200,
};
const wallet: ConnectedCardanoWallet = {
  id: "lace", isLive: true, networkId: 0, wrongNetwork: false, hasCollateral: false, pkh, addressHex,
  tag: "Preprod", short: "fixture", bech32Address: "addr_test1fixture", lovelace: "0",
};
const pass: Pass = {
  id: "PK-FIXTURE", tierName: "General", status: "active", eventId, tierId, txHash: "b8".repeat(32),
  assetId: "09".repeat(28), refUtxoTxHash: "b8".repeat(32), refUtxoIndex: 0,
  chainTicket: {
    version: 1, name: "Fixture",
    extra: { eventId, tierId, studentOnly: false, authorizedHolderPkh: pkh, organizerPkh: "aa".repeat(28),
      maxResaleBps: 10_500, royaltyBps: 0, faceValueLovelace: 2_000_000, status: "active" },
  },
};
const expectedAssetName = "000de140" + pass.assetId;
const challenge = { challengeId: "c8".repeat(32), addressHex, payloadHex: "0001ab", expiresAtUnixMs: start + 300_000 };

function fixture(t: TestContext) {
  setCsrfToken("gate-test-token");
  t.after(() => setCsrfToken(null));
  const signal = new AbortController();
  const state = { time: start + 100, address: addressHex, network: 0, upstream: 200, signature: "a01e",
    key: "a22c", proofRequests: [] as string[][], revoked: false, change: {} as Partial<GateSessionInfo>,
    beforeSign: undefined as (() => void) | undefined, returnedAddress: addressHex };
  let session: GateSessionInfo;
  const clockSamples: number[] = [];
  const fetch = t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    if (path === "/api/v1/health") {
      assert.equal(init.cache, "no-store");
      assert.ok(clockSamples.length);
      return Response.json({ status: "ok" }, { headers: { "X-Portkey-Time": String(clockSamples.shift()) } });
    }
    assert.equal(init.credentials, "same-origin");
    assert.ok(path.startsWith(`/api/v1/events/${eventId}/gate-sessions`));
    if (init.method === "POST" || init.method === "DELETE") assert.equal(new Headers(init.headers).get("X-CSRF-Token"), "gate-test-token");
    if (state.upstream !== 200) return Response.json({ error: { code: "GATE_UNAVAILABLE" } }, { status: state.upstream });
    if (path.endsWith("/challenge")) {
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body, { assetNameHex: expectedAssetName, policyId: config.policyId, addressHex, temporaryPublicKey: body.temporaryPublicKey });
      assert.match(body.temporaryPublicKey, /^[0-9a-f]{64}$/);
      session = { state: "active", gateSessionId: "d9".repeat(32), ticket: admissionTicket(pass, config, wallet),
        eventId, tierId, temporaryPublicKey: body.temporaryPublicKey, createdAtUnixMs: start,
        expiresAtUnixMs: start + 88_000 };
      return Response.json({ ...challenge, addressHex: state.returnedAddress });
    }
    if (init.method === "POST") {
      assert.deepEqual(JSON.parse(String(init.body)), { challengeId: challenge.challengeId, signature: state.signature, key: state.key });
      return Response.json({ ...session, ...state.change }, { status: 201 });
    }
    if (init.method === "DELETE") {
      state.revoked = true;
      return new Response(null, { status: 204 });
    }
    return Response.json({ ...session, state: state.revoked ? "revoked" : "active" });
  });
  const openWallet = async () => ({
    async getNetworkId() { return state.network; },
    async getChangeAddress() { return state.address; },
    async signData(address: string, bytes: string) {
      state.proofRequests.push([address, bytes]);
      state.beforeSign?.();
      return { signature: state.signature, key: state.key };
    },
  });
  return { signal, state, fetch, openWallet, clockSamples, now: () => state.time,
    activate: (connected = wallet) => activateGateSession({ pass, config, connected, openWallet, signal: signal.signal, now: () => state.time }),
  };
}

test("gate activation signs the server's exact hex for the complete CIP-68 asset and exports only the public key", async (t) => {
  const f = fixture(t);
  const result = await f.activate();
  assert.deepEqual(f.state.proofRequests, [[challenge.addressHex, challenge.payloadHex]]);
  assert.equal(result.info.ticket.assetNameHex, expectedAssetName);
  assert.equal(result.info.ticket.destinationGenesisHash, config.destinationGenesisHash);
  assert.equal(result.privateKey.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("pkcs8", result.privateKey));
  assert.equal(f.fetch.mock.calls.length, 2);

  const rendered = await renderGateQr(result, f.signal.signal, f.now);
  assert.ok(rendered);
  const decoded = decodeGateQr(rendered.qr);
  assert.ok(decoded);
  assert.equal(decoded.timeSlot, start / GATE_QR_SLOT_MS);
  assert.equal(decoded.expiresAtUnixMs, start + GATE_QR_SLOT_MS);
  const publicKey = await crypto.subtle.importKey("raw", Buffer.from(result.info.temporaryPublicKey, "hex"), "Ed25519", false, ["verify"]);
  assert.equal(await crypto.subtle.verify("Ed25519", publicKey, Buffer.from(decoded.signature, "hex"), encodeGateQrSigningBytes(decoded)), true);
});

test("rotates the canonical QR at the slot boundary and stops at session expiry or logout cancellation", async (t) => {
  const f = fixture(t);
  const active = await f.activate();
  const first = await renderGateQr(active, f.signal.signal, f.now);
  f.state.time = start + GATE_QR_SLOT_MS;
  const next = await renderGateQr(active, f.signal.signal, f.now);
  assert.ok(first && next);
  assert.notEqual(first.qr, next.qr);
  assert.equal(decodeGateQr(next.qr)?.timeSlot, start / GATE_QR_SLOT_MS + 1);
  f.state.time = active.info.expiresAtUnixMs;
  assert.equal(await renderGateQr(active, f.signal.signal, f.now), null);
  await assert.rejects(verifyActiveGateSession(active, f.signal.signal, f.now), /expired/);
  f.state.time = start + 1;
  f.signal.abort();
  await assert.rejects(renderGateQr(active, f.signal.signal, f.now), { name: "AbortError" });
});

test("clipboard gets only the currently displayed signed QR of a live session", async (t) => {
  const f = fixture(t);
  const active = await f.activate();
  const first = await renderGateQr(active, f.signal.signal, f.now);
  assert.ok(first);
  const writes: string[] = [];
  const copy = (qr: string) => copyGateQr(active, qr, f.signal.signal, async text => { writes.push(text); }, f.now);
  await copy(first.qr);
  await assert.rejects(copy(first.qr + " "), /QR changed/);
  f.state.time += GATE_QR_SLOT_MS;
  await assert.rejects(copy(first.qr), /QR changed/);
  const next = await renderGateQr(active, f.signal.signal, f.now);
  assert.ok(next);
  await revokeGateSessionApi(eventId, active.info.gateSessionId);
  await assert.rejects(copy(next.qr), /revoked/);
  assert.deepEqual(writes, [first.qr]);
});

test("discards a signature that finishes after its QR slot closes", async (t) => {
  const f = fixture(t);
  const active = await f.activate();
  const realSign = crypto.subtle.sign.bind(crypto.subtle);
  f.state.time = start + GATE_QR_SLOT_MS - 1;
  t.mock.method(crypto.subtle, "sign", async (...args: Parameters<SubtleCrypto["sign"]>) => {
    const bytes = await realSign(...args);
    f.state.time = start + GATE_QR_SLOT_MS;
    return bytes;
  });
  assert.equal(await renderGateQr(active, f.signal.signal, f.now), null);
});

test("wallet switching blocks activation and removes authorization from an active wallet session", async (t) => {
  const f = fixture(t);
  const active = await f.activate();
  f.state.address = "60" + "31".repeat(28);
  await assert.rejects(verifyActiveGateSession(active, f.signal.signal, f.now), /wallet account or network changed/);
  f.state.address = addressHex;
  f.state.beforeSign = () => { f.state.network = 1; };
  await assert.rejects(f.activate(), /wallet account or network changed/);
  assert.equal(f.fetch.mock.calls.filter((call) => call.arguments[1]?.method === "POST").length, 3);
});

test("reports missing Ed25519 support before opening a wallet or contacting the backend", async (t) => {
  const f = fixture(t);
  t.mock.method(crypto.subtle, "generateKey", async () => { throw new Error("Unsupported"); });
  await assert.rejects(f.activate(), /Ed25519 Web Crypto over HTTPS or localhost/);
  assert.equal(f.fetch.mock.calls.length, 0);
});

test("explicit revocation, server logout and provider unavailable all fail closed", async (t) => {
  const f = fixture(t);
  const active = await f.activate();
  await revokeGateSessionApi(eventId, active.info.gateSessionId);
  await assert.rejects(verifyActiveGateSession(active, f.signal.signal, f.now), /revoked/);
  f.state.upstream = 401;
  await assert.rejects(verifyActiveGateSession(active, f.signal.signal, f.now), { status: 401 });
  f.state.upstream = 503;
  await assert.rejects(f.activate(), { status: 503 });
});

test("a listed General ticket cannot open a gate session even if the pass display is stale", () => {
  const ticket = pass.chainTicket!;
  const listed = { ...ticket, extra: { ...ticket.extra, status: "listed" as const, askPriceLovelace: 2_000_000 } };
  assert.throws(() => admissionTicket({ ...pass, status: "listed" }, config, wallet), /active on-chain ticket/);
  assert.throws(() => admissionTicket({ ...pass, chainTicket: listed }, config, wallet), /active on-chain ticket/);
  assert.equal(admissionTicket(pass, config, wallet).assetNameHex, expectedAssetName);
});

test("rejects a fabricated pass, preview wallet, zero proof and a substituted session binding", async (t) => {
  const f = fixture(t);
  assert.throws(() => admissionTicket({ ...pass, chainTicket: undefined }, config, wallet), /active on-chain ticket/);
  await assert.rejects(f.activate({ ...wallet, isLive: false }), /Preprod wallet/);
  assert.equal(f.fetch.mock.calls.length, 0);
  f.state.signature = "00".repeat(64);
  await assert.rejects(f.activate(), /CIP-30 signature/);
  assert.equal(f.fetch.mock.calls.length, 1);
  f.state.signature = "ab";
  f.state.change = { tierId: eventId };
  await assert.rejects(f.activate(), /does not match/);
  f.state.returnedAddress = "60" + "cc".repeat(28);
  await assert.rejects(f.activate(), /challenge is invalid/);
});

test("removes old persisted gate private keys without reading them or touching other storage", () => {
  const keys = ["portkey.gate.session.v1:one", "portkey:v3", "portkey.gate.session.v1:two"];
  const storage = {
    get length() { return keys.length; },
    key(index: number) { return keys[index] ?? null; },
    removeItem(key: string) { keys.splice(keys.indexOf(key), 1); },
  };
  clearLegacyGateKeys(storage);
  assert.deepEqual(keys, ["portkey:v3"]);
});

test("QR admission guidance uses the event time zone and the server's inclusive start and exclusive end", () => {
  const event = { startsAt: "2027-03-20T13:30:00Z", endsAt: "2027-03-20T16:30:00Z", timeZone: "Asia/Colombo" };
  const start = Date.parse(event.startsAt);
  const end = Date.parse(event.endsAt);
  assert.match(gateAdmissionNotice(event, start - 1)!, /opens on 20 Mar 2027.*19:00.*GMT\+5:30/);
  const early = { ...event, admissionOpensAt: new Date(start - 3_600_000).toISOString() };
  assert.match(gateAdmissionNotice(early, start - 3_600_001)!, /18:00/);
  assert.equal(gateAdmissionNotice(early, start - 3_600_000), null);
  assert.match(gateAdmissionNotice(early, end)!, /ended/);
  assert.equal(gateAdmissionNotice(event, start), null);
  assert.equal(gateAdmissionNotice(event, end - 1), null);
  assert.match(gateAdmissionNotice(event, end)!, /ended on 20 Mar 2027.*22:00/);
  assert.equal(gateAdmissionNotice({ ...event, startsAt: undefined }, start - 1), null);
  assert.match(gateAdmissionNotice({ ...event, timeZone: "invalid" }, start - 1)!, /13:30:00 GMT/);
});

test("activation resynchronises after wallet approval without another signature or activation", async t => {
  const f = fixture(t);
  f.clockSamples.push(start - 24_000, start + 1_000);
  const active = await activateGateSession({ pass, config, connected: wallet, openWallet: f.openWallet, signal: f.signal.signal });
  assert.equal(f.state.proofRequests.length, 1);
  assert.deepEqual(f.fetch.mock.calls.map(call => call.arguments[0]), [
    "/api/v1/health", `/api/v1/events/${eventId}/gate-sessions/challenge`,
    `/api/v1/events/${eventId}/gate-sessions`, "/api/v1/health",
  ]);
  const signed = await renderGateQr(active, f.signal.signal);
  assert.equal(decodeGateQr(signed?.qr)?.timeSlot, start / GATE_QR_SLOT_MS);
});

test("a fresh API clock still rejects future or expired gate sessions", async t => {
  const f = fixture(t);
  const activate = () => activateGateSession({ pass, config, connected: wallet, openWallet: f.openWallet, signal: f.signal.signal });
  f.clockSamples.push(start - 24_000, start - 5_000);
  await assert.rejects(activate(), /ahead of the API clock/);
  f.clockSamples.push(start - 24_000, start + 88_000);
  await assert.rejects(activate(), /expired/);
});

test("the current gate slot tracks the API even when the browser clock is behind", async t => {
  const f = fixture(t);
  const active = await f.activate();
  f.fetch.mock.mockImplementation(async () => Response.json({ status: "ok" }, {
    headers: { "X-Portkey-Time": String(start + 1000) },
  }));
  t.mock.method(Date, "now", () => start - 84_000);
  active.now = await gateClock(f.signal.signal);
  const signed = await renderGateQr(active, f.signal.signal);
  assert.equal(decodeGateQr(signed?.qr)?.timeSlot, start / GATE_QR_SLOT_MS);
  assert.equal(signed?.expiresAtUnixMs, start + GATE_QR_SLOT_MS);
  f.fetch.mock.mockImplementation(async () => Response.json({ status: "ok" }));
  await assert.rejects(gateClock(f.signal.signal), /synchronise/);
});
