# Atomic gate check-in reservations

A scanner can reserve one Cardano ticket for redemption. A new reservation is durable local state with lifecycle value `pending_redemption`. A trusted redemption provider can process the reservation and confirm the ticket transition on Cardano. [Redemption and reconciliation](gate-redemption.md)

## Scanner API

Paths are relative to `/api/v1`. Use an authenticated scanner or event-owner session. The POST requires the configured Origin, the existing session cookie, and its `X-CSRF-Token`.

| Method and path | Result |
| --- | --- |
| `POST /events/{eventId}/gate-qr/validate` | Validates the scanned code and ownership. Returns `200 {"state":"verified_not_admitted"}`. |
| `POST /events/{eventId}/check-ins` | Revalidates the exact signed QR and attempts to reserve the ticket. Returns `202` for a new reservation or `409` for an existing one. |
| `GET /events/{eventId}/check-ins/{checkInId}` | Returns the persisted redemption state with `200` to authorized event and gate staff. |

The check-in POST accepts the same body as QR validation.

```json
{"qr":"<exact scanned QR text>","gate":"north"}
```

Restricted scanners supply their assigned gate explicitly. Event owners and event-wide scanners can omit it, in which case the reservation records `"gate": null`.

```json
{
  "state": "pending_redemption",
  "checkInId": "<64 lowercase hex characters>",
  "eventId": "<event UUID>",
  "tierId": "<tier UUID>",
  "gate": "north",
  "createdAtUnixMs": 1797070000000
}
```

The POST response always starts in the state shown above. GET can also return the prepared transaction ID, the timestamp when submission could first begin, a sanitized failure code, or the block and transaction evidence for a confirmed redemption. An authorized retry that passes current QR and ticket checks returns `409` with the existing reservation and its current redemption state.

```json
{
  "state": "reservation_exists",
  "reservation": {
    "state": "pending_redemption",
    "checkInId": "<original check-in ID>",
    "eventId": "<event UUID>",
    "tierId": "<tier UUID>",
    "gate": "north",
    "createdAtUnixMs": 1797070000000
  }
}
```

If the original reservation belongs to another event or is outside the caller's gate scope, the duplicate returns only `{"state":"reservation_exists"}`. GET checks current scanner assignment and scopes the lookup by event and ID. A gate-restricted scanner may read only reservations recorded at that gate. Event owners and event-wide scanners can read reservations for all gates at their event, including records without a gate. The public fields are limited to reservation metadata, redemption state, sanitized failure and applicable transaction evidence.

### Recovery and limits

If a POST response is lost, use GET when the check-in ID is known. Otherwise retry the POST with a still-valid QR or scan a fresh one for the same ticket. The POST rechecks ownership and eligibility, so a redeemed ticket may fail validation before duplicate details can be returned. GET uses the durable record independently of the attendee's login, QR, gate session, admission window, and provider availability.

| Operation | Per account per minute | Per connected IP per minute |
| --- | ---: | ---: |
| Reserve | 30 | 180 |
| Read status | 60 | 300 |

Quotas persist in SQLite, use fixed one-minute windows and use the connected peer's IP. A reverse proxy's clients share its IP quota. The backend charges the quota before QR signature verification and ownership lookup.

| HTTP | Errors and outcomes |
| --- | --- |
| 400 | `INVALID_REQUEST`, `GATE_QR_INVALID`, or `GATE_QR_LIFETIME_INVALID`. |
| 401 | `UNAUTHENTICATED`, including a scanner login that expired during ownership verification. |
| 403 | `ORIGIN_FORBIDDEN`, `CSRF_INVALID`, `SCANNER_FORBIDDEN`, `SCANNER_GATE_REQUIRED`, or `GATE_QR_SIGNATURE_INVALID`. |
| 404 | `GATE_TICKET_NOT_FOUND` on a fresh authoritative absence, or `GATE_CHECK_IN_NOT_FOUND` for a missing reservation or one outside the requested event or gate scope. |
| 409 | `reservation_exists`, or `GATE_QR_NOT_YET_VALID`, `GATE_SESSION_INACTIVE`, `GATE_QR_SCOPE_MISMATCH`, `GATE_TICKET_SCOPE_MISMATCH`, `GATE_TICKET_INELIGIBLE`, or `GATE_TICKET_OWNER_CHANGED`. |
| 410 | `GATE_QR_EXPIRED`. Scan a fresh code. |
| 413, 415 | `BODY_TOO_LARGE` for over 32 KiB, or `JSON_REQUIRED`. |
| 429 | `GATE_CHECK_IN_RATE_LIMITED`, with `Retry-After`. |
| 500 | `INTERNAL_ERROR`, including a failed reservation write. Use the recovery flow if the outcome is uncertain. |
| 503 | `GATE_OWNERSHIP_UNAVAILABLE`, `GATE_OWNERSHIP_STALE`, or `GATE_OWNERSHIP_INVALID`. The production server requires an authoritative adapter to reserve. |

## Persistence and concurrency

The unique key is the Cardano Shelley destination genesis hash, minting policy ID, and exact asset name bytes. Migration 008 stores the canonical lowercase hex for those bytes as three columns in a unique constraint. Leading zeroes and empty asset names are preserved. Different policies and networks have separate identities. The QR time slot, session ID, event, scanner, and gate are not part of the unique key.

The server completes QR verification and the asynchronous ownership read before taking a SQLite write lock. Inside `BEGIN IMMEDIATE`, it calls the validator's synchronous `recheckLocal()` to check the scanner login and assignment, gate session and attendee login, admission window, QR expiry, and ownership-observation freshness. The same server timestamp is used for the reservation. The insert targets the ticket's unique constraint with `ON CONFLICT ... DO NOTHING`. Racing scans therefore produce one row and an existing-reservation response, including across separate database connections. Other insert errors roll back the transaction. [SQLite transactions](https://sqlite.org/lang_transaction.html) · [SQLite UPSERT](https://sqlite.org/lang_upsert.html)

The durable row keeps the ticket identity, event, tier, gate, scanner account, gate-session reference, owner payment key hash, observed block height and hash, observation time and creation time. Migration 009 adds a separate lifecycle row linked to the original reservation. Logout, QR or session expiry, restart, and failed or uncertain redemption all preserve the reservation. Read access still requires current scanner or event-owner authority.

## Frontend scanner

The scanner gets its event and gate from the authenticated `GET /api/v1/scanner/events` response. The response includes the account ID and `redemptionEnabled`. The scanner checks the account ID against the signed-in account before opening its controls. When the worker is disabled, the scanner explains that a new reservation will remain pending. The camera uses the decoded text verbatim. Staff can also paste QR text. The QR validation endpoint is available as a preview and creates no reservation.

```ts
const response = await fetch(`${apiOrigin}/api/v1/events/${eventId}/check-ins`, {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
  body: JSON.stringify({ qr: scannerText, gate: selectedGate }),
});
const result = await response.json();
if (response.status === 202 && result.state === 'pending_redemption') {
  showPending(result.checkInId);
} else if (response.status === 409 && result.state === 'reservation_exists') {
  showExistingReservation(result.reservation);
}
```

The scanner stores public check-in IDs by account, event and assigned gate and rereads their status from the server after reload. If a POST response is lost before the check-in ID arrives, scan a still-valid or freshly rotated QR for the same ticket to recover the existing reservation where the backend can return it. The scanner stops camera access and polling when leaving the selected scope. It shows reservation, submission, uncertainty, conflict and failure as separate outcomes. Use `redemption_confirmed` to display Cardano redemption evidence. A status or duplicate response reports recorded history and conveys no permission to admit someone again. Staff still handle physical admission. Multiple presentations of a copied QR contend for the same local reservation. [Lifecycle states and Cardano integration checklist](gate-redemption.md)
