import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiClientError, deleteApiDraft, patchApiEvent, setCsrfToken } from "../src/lib/api.ts";
import {
  addHoursLocal,
  buildCalendarDays,
  eventInstant,
  eventTime,
  formatDisplayDateTime,
  parseLocalDateTime,
  tierDraft,
  tierFields,
  toUnits,
} from "../src/lib/event-form.ts";

test("event times use the venue zone and preserve unedited seconds", () => {
  const zone = "Asia/Colombo";
  const original = "2027-02-21T19:30:42.123Z";
  assert.equal(eventTime(original, zone), "2027-02-22T01:00");
  assert.equal(eventInstant("2027-02-22T01:00", zone, original), original);
  assert.equal(eventInstant("2027-02-22T02:30", zone, original), "2027-02-21T21:00:00.000Z");
  assert.equal(eventInstant("2027-02-30T07:00", zone), null);
  assert.equal(eventInstant("2027-03-14T02:30", "America/New_York"), null);
  assert.equal(eventInstant("", zone), null);
});

test("renames preserve tier IDs and all six decimal places, new tiers omit IDs", () => {
  const tier = { id: "retained", name: "General", priceLovelace: 3_245_678, priceLkr: 649, supply: 40, sold: 0 };
  const draft = tierDraft(tier);
  assert.equal(draft.priceAda, "3.245678");
  assert.deepEqual(tierFields({ ...draft, name: " Early bird ", supply: "21" }), {
    id: tier.id, name: "Early bird", priceLovelace: tier.priceLovelace, supply: 21, studentOnly: false,
  });
  assert.deepEqual(tierFields({ name: "Student", priceAda: "2.000001", supply: "100", studentOnly: true }), {
    name: "Student", priceLovelace: 2_000_001, supply: 100, studentOnly: true,
  });
  for (const priceLovelace of [2_000_000, 10_000_000, 2_001_230, Number.MAX_SAFE_INTEGER]) {
    assert.equal(tierFields(tierDraft({ ...tier, priceLovelace })).priceLovelace, priceLovelace);
  }
});

test("percentages preserve zero and fractional basis points are rejected", () => {
  assert.equal(toUnits("0", 2), 0);
  assert.equal(toUnits("115.55", 2), 11555);
  assert.equal(toUnits(".5", 2), 50);
  for (const invalid of ["", "-1", "5.001", "1e3", "NaN", "100000000000000000"]) {
    assert.ok(Number.isNaN(toUnits(invalid, 2)));
  }
  assert.ok(Number.isNaN(toUnits("2.0000001", 6)));
});

test("PATCH and DELETE keep session protection and surface registration errors", async (t) => {
  const error = { code: "EVENT_SETTINGS_FROZEN", message: "A registration request already exists" };
  const methods: string[] = [];
  setCsrfToken("test-csrf");
  t.after(() => setCsrfToken(null));
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/v1/events/owned");
    assert.equal(init.credentials, "same-origin");
    assert.equal(new Headers(init.headers).get("X-CSRF-Token"), "test-csrf");
    methods.push(String(init.method));
    return Response.json({ error }, { status: 409 });
  });
  for (const operation of [() => patchApiEvent("owned", { poster: "/posters/mora.jpg" }), () => deleteApiDraft("owned")]) {
    await assert.rejects(operation, (failure) => failure instanceof ApiClientError &&
      failure.status === 409 && failure.code === error.code && failure.message === error.message);
  }
  assert.deepEqual(methods, ["PATCH", "DELETE"]);
});

test("calendar picker helpers parse, format, shift 3 hours, and align Monday-first grid", () => {
  assert.deepEqual(parseLocalDateTime("2026-12-19T19:00"), {
    dateKey: "2026-12-19",
    hour: "19",
    minute: "00",
  });
  assert.equal(parseLocalDateTime("invalid"), null);
  assert.equal(formatDisplayDateTime("2026-12-19T19:00"), "Sat, 19 Dec 2026 · 19:00");
  assert.equal(addHoursLocal("2026-12-19T22:00", 3), "2026-12-20T01:00");

  // December 2026 starts on Tuesday (offset 1 from Monday), 31 days -> 35 cells
  const dec2026 = buildCalendarDays(2026, 11);
  assert.equal(dec2026.length, 35);
  assert.deepEqual(dec2026[0], { dateKey: "2026-11-30", day: 30, inCurrentMonth: false });
  assert.deepEqual(dec2026[1], { dateKey: "2026-12-01", day: 1, inCurrentMonth: true });
  assert.deepEqual(dec2026[31], { dateKey: "2026-12-31", day: 31, inCurrentMonth: true });
  assert.equal(eventInstant(`${dec2026[19]!.dateKey}T19:00`, "Asia/Colombo"), "2026-12-19T13:30:00.000Z");
});
