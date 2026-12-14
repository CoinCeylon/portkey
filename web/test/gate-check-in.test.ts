import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import vector from "../../tests/gate-qr-v1.fixture.json" with { type: "json" };
import type { GateCheckInInfo } from "../../packages/shared-types/gate-checkin.ts";
import { getScannerAssignmentsApi, setCsrfToken } from "../src/lib/api.ts";
import { checkInError, checkInLabel, createReservationRequest, isAmbiguousReservation, isTerminalCheckIn, loadCheckInRecovery,
  pastedQrExpiry, pastedQrSeconds, pollCheckIn, rememberCheckIn, reserveCheckIn, saveCheckInRecovery } from "../src/lib/gate-check-in.ts";

const scope = { accountId: "scanner-account", eventId: "a18cf5b5-3a7d-4006-a09f-e66174cec635", gate: "door-b" };
const path = `/api/v1/events/${scope.eventId}/check-ins`;
const pending: GateCheckInInfo = {
  state: "pending_redemption", checkInId: "d8".repeat(32), eventId: scope.eventId, tierId: "611d0d97-91ea-4e49-9825-b4e8994d4335",
  gate: scope.gate, createdAtUnixMs: 1_798_884_300_000,
};
const confirmed: GateCheckInInfo = {
  ...pending, state: "redemption_confirmed", transactionId: "27".repeat(32),
  confirmation: { transactionId: "27".repeat(32), blockHash: "28".repeat(32), blockHeight: 300, confirmations: 3 },
};

function useFetch(t: TestContext, reply: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  setCsrfToken("scanner-test-csrf");
  t.after(() => setCsrfToken(null));
  return t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    assert.equal(init?.credentials, "same-origin");
    assert.ok(url === "/api/v1/scanner/events" || url === path || url === `${path}/${pending.checkInId}`);
    return reply(url, init);
  });
}

test("the pasted copy expires independently of the attendee's next QR and must match the scanner event", () => {
  const expiry = pastedQrExpiry(vector.qr, scope.eventId);
  assert.equal(expiry, 1_798_884_330_000);
  assert.equal(pastedQrSeconds(expiry, expiry - 13_000), 13);
  assert.equal(pastedQrSeconds(expiry, expiry - 1), 1);
  assert.equal(pastedQrSeconds(expiry, expiry), 0);
  assert.equal(pastedQrSeconds(expiry, expiry + 30_000), 0);
  assert.equal(pastedQrExpiry(vector.qr, "other-event"), null);
  assert.equal(pastedQrExpiry(vector.qr + vector.qr, scope.eventId), null);
});

test("submits exact signed QR to the scoped reservation endpoint and handles 202 as pending", async (t) => {
  const fetch = useFetch(t, (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.qr, vector.qr);
    assert.equal(new Headers(init?.headers).get("X-CSRF-Token"), "scanner-test-csrf");
    assert.equal(init?.method, "POST");
    assert.deepEqual(Object.keys(body).sort(), body.gate === undefined ? ["qr"] : ["gate", "qr"]);
    return Response.json({ ...pending, gate: body.gate ?? null }, { status: 202 });
  });
  const reserved = await reserveCheckIn(scope, vector.qr);
  assert.equal(reserved.kind, "reserved");
  assert.equal(reserved.reservation?.checkInId, pending.checkInId);
  assert.equal(reserved.reservation?.state, "pending_redemption");
  assert.equal(checkInLabel(pending), "Awaiting blockchain redemption");
  assert.equal(isTerminalCheckIn(pending.state), false);
  await reserveCheckIn({ ...scope, gate: null }, vector.qr);
  assert.equal(JSON.parse(String(fetch.mock.calls[1].arguments[1]?.body)).gate, undefined);
});

test("handles only reservation_exists as a duplicate and keeps recorded confirmations historical", async (t) => {
  const responses = [
    Response.json({ state: "reservation_exists", reservation: confirmed }, { status: 409 }),
    Response.json({ state: "reservation_exists" }, { status: 409 }),
    Response.json({ error: { code: "GATE_TICKET_OWNER_CHANGED" } }, { status: 409 }),
    Response.json(pending, { status: 200 }),
  ];
  useFetch(t, () => responses.shift()!);
  const duplicate = await reserveCheckIn(scope, vector.qr);
  assert.equal(duplicate.kind, "duplicate");
  assert.equal(duplicate.reservation?.confirmation?.transactionId, confirmed.transactionId);
  assert.deepEqual(await reserveCheckIn(scope, vector.qr), { kind: "duplicate", reservation: undefined });
  await assert.rejects(reserveCheckIn(scope, vector.qr), { status: 409, code: "GATE_TICKET_OWNER_CHANGED" });
  await assert.rejects(reserveCheckIn(scope, vector.qr), { code: "INVALID_CHECK_IN_RESPONSE" });
});

test("preserves invalid QR, expiry, changed ownership, gate mismatch and unavailable service outcomes", async (t) => {
  const failures = [
    [400, "GATE_QR_INVALID", "Invalid ticket or QR"],
    [410, "GATE_QR_EXPIRED", "QR expired"],
    [409, "GATE_TICKET_OWNER_CHANGED", "Ticket ownership changed"],
    [403, "SCANNER_GATE_REQUIRED", "selected event or gate"],
    [503, "GATE_OWNERSHIP_UNAVAILABLE", "Cardano ownership service is unavailable"],
    [500, "INTERNAL_ERROR", "Request failed"],
  ] as const;
  let index = 0;
  useFetch(t, () => {
    const [status, code] = failures[index++];
    return Response.json({ error: { code } }, { status });
  });
  for (const [status, code, message] of failures) {
    await assert.rejects(reserveCheckIn(scope, vector.qr), (error: unknown) => {
      assert.deepEqual({ status: (error as { status: number }).status, code: (error as { code: string }).code }, { status, code });
      assert.ok(checkInError(error).includes(message));
      assert.equal(isAmbiguousReservation(error), status === 500);
      return true;
    });
  }
});

test("uses the authenticated scanner assignments and explicit worker status", async (t) => {
  useFetch(t, (_url, init) => {
    assert.notEqual(init?.method, "POST");
    return Response.json({ accountId: scope.accountId, events: [{ id: scope.eventId, title: "Event", gate: scope.gate,
      authorisedAs: "scanner" }], redemptionEnabled: false });
  });
  const assignment = await getScannerAssignmentsApi();
  assert.equal(assignment.accountId, scope.accountId);
  assert.equal(assignment.events[0].gate, scope.gate);
  assert.equal(assignment.redemptionEnabled, false);
});

test("reload recovery stores public check-in IDs only, scoped to account, event and assigned gate", () => {
  const entries = new Map<string, string>();
  const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); } };
  saveCheckInRecovery(storage, scope, { ids: [], uncertain: true });
  assert.deepEqual(loadCheckInRecovery(storage, scope), { ids: [], uncertain: true });
  saveCheckInRecovery(storage, scope, rememberCheckIn(loadCheckInRecovery(storage, scope), pending.checkInId));
  assert.deepEqual(loadCheckInRecovery(storage, scope), { ids: [pending.checkInId], uncertain: false });
  for (const other of [{ ...scope, accountId: "other" }, { ...scope, eventId: "other" }, { ...scope, gate: null }]) {
    assert.deepEqual(loadCheckInRecovery(storage, other), { ids: [], uncertain: false });
  }
  assert.ok([...entries.values()].every((entry) => !entry.includes("portkey:gate-qr")));
});

test("concurrent camera detections share one reservation request and can be cancelled on exit", async (t) => {
  const request = createReservationRequest();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const fetch = useFetch(t, async (_path, init) => {
    await blocked;
    init?.signal?.throwIfAborted();
    return Response.json(pending, { status: 202 });
  });
  const submit = () => request.run(async (signal) => { await reserveCheckIn(scope, vector.qr, signal); });
  const first = submit();
  await submit();
  assert.equal(fetch.mock.calls.length, 1);
  request.cancel();
  release();
  await assert.rejects(first, { name: "AbortError" });
});

test("polling backs off through pending and uncertain until exact confirmation is present", async (t) => {
  const responses = [Response.json(pending), Response.json({ ...pending, state: "redemption_uncertain" }),
    Response.json({ error: { code: "GATE_CHECK_IN_RATE_LIMITED" } }, { status: 429, headers: { "Retry-After": "6" } }), Response.json(confirmed)];
  const fetch = useFetch(t, () => responses.shift()!);
  const states: GateCheckInInfo[] = [];
  const notices: string[] = [];
  const waits: number[] = [];
  let time = 0;
  await pollCheckIn(scope, pending.checkInId, {
    signal: new AbortController().signal, onUpdate: (state) => states.push(state),
    onUnavailable: (notice) => notices.push(notice), now: () => time,
    async pause(ms) { waits.push(ms); time += ms; },
  });
  assert.equal(fetch.mock.calls.length, 4);
  assert.deepEqual(waits, [1000, 2000, 6000]);
  assert.deepEqual(states.map((status) => checkInLabel(status)), ["Awaiting blockchain redemption", "Redemption outcome uncertain", "Cardano redemption confirmed"]);
  assert.deepEqual(states[2].confirmation, confirmed.confirmation);
  assert.equal(notices.length, 1);
});

test("polling rejects mismatched, malformed or inaccessible confirmations and never yields a positive status", async (t) => {
  const replies = [
    Response.json({ ...confirmed, gate: "door-a" }),
    Response.json({ ...confirmed, checkInId: "ab".repeat(32) }),
    Response.json({ ...confirmed, confirmation: undefined }),
    Response.json({ error: { code: "GATE_CHECK_IN_NOT_FOUND" } }, { status: 404 }),
  ];
  useFetch(t, () => replies.shift()!);
  for (const code of ["INVALID_CHECK_IN_RESPONSE", "INVALID_CHECK_IN_RESPONSE", "INVALID_CHECK_IN_RESPONSE", "GATE_CHECK_IN_NOT_FOUND"]) {
    await assert.rejects(pollCheckIn(scope, pending.checkInId, { signal: new AbortController().signal,
      onUpdate: () => assert.fail("Unverified confirmation"), onUnavailable: () => assert.fail("Invalid response should stop recovery"),
    }), { code });
  }
});

test("polling stops at a bounded deadline and on scanner exit", async (t) => {
  const fetch = useFetch(t, () => Response.json(pending));
  const notices: string[] = [];
  let time = 0;
  const signal = new AbortController();
  await pollCheckIn(scope, pending.checkInId, { signal: signal.signal, timeoutMs: 2_500, now: () => time,
    onUpdate() {}, onUnavailable: (notice) => notices.push(notice),
    async pause(ms) { time += ms; },
  });
  assert.equal(fetch.mock.calls.length, 2);
  assert.equal(notices.length, 1);
  await pollCheckIn(scope, pending.checkInId, { signal: signal.signal, onUpdate() {}, onUnavailable: () => assert.fail("Exited"),
    async pause() { signal.abort(); },
  });
  assert.equal(fetch.mock.calls.length, 3);
});
