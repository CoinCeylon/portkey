# Atomic gate check-in reservations

A scanner can reserve one Cardano ticket for redemption. A reservation is durable local state with lifecycle value `pending_redemption`. Final admission requires authoritative Cardano redemption confirmation in B7.2c.

## Scanner API

Paths are relative to `/api/v1`. Use an authenticated scanner or event-owner session. The POST requires the configured Origin, the existing session cookie, and its `X-CSRF-Token`.

| Method and path | Result |
| --- | --- |
| `POST /events/{eventId}/gate-qr/validate` | Validates the scanned code and ownership. Returns `200 {"state":"verified_not_admitted"}`. |
| `POST /events/{eventId}/check-ins` | Revalidates the exact signed QR and attempts to reserve the ticket. Returns `202` for a new reservation or `409` for an existing one. |
| `GET /events/{eventId}/check-ins/{checkInId}` | Returns the current local reservation state with `200` to authorized event and gate staff. |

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

Both a new reservation and GET status have this shape. An authorized retry for the same ticket returns `409` with the existing reservation, including its original ID, gate, and timestamp.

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

If the original reservation belongs to another event or is outside the caller's gate scope, the duplicate returns only `{"state":"reservation_exists"}`. GET checks current scanner assignment and scopes the lookup by event and ID. A gate-restricted scanner may read only reservations recorded at that gate. Event owners and event-wide scanners can read reservations for all gates at their event, including records without a gate. These responses expose no owner hash, wallet proof, scanner account ID, or ownership evidence.

### Recovery and limits

If a POST response is lost, use GET when the check-in ID is known. Otherwise retry the POST with a still-valid QR or scan a fresh one for the same ticket. This rechecks ownership and permissions and returns the original reservation when the scanner is authorized to see it. GET uses the durable record independently of the attendee's login, QR, gate session, admission window, and provider availability. It reports the local lifecycle.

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

The durable row keeps the ticket identity, event, tier, gate, scanner account, gate-session reference, owner payment key hash, observed block height and hash, observation time, creation time and lifecycle state. References are historical identifiers with no cascading deletes. Logout, session or QR expiry, and server restart leave the reservation in place. Read access still requires a current event assignment. Retain the records for audit and reconciliation. There are no release, reset, override or final-admission transitions in this milestone.

## Frontend scanner handoff

Use the selected event and gate from the existing scanner assignment. The QR validation endpoint can be used as a preview. Send the exact scanned text to the reservation endpoint to create a pending reservation. A preview response has no authority to reserve a ticket.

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

Display pending redemption separately from the final admission-success verdict. If a duplicate omits its details, keep the existing-reservation message without showing a ticket holder or an admission success. A copied QR can still be presented within its validity window. Multiple scans contend for the same local reservation.

## B7.2c Cardano handoff

Start redemption from the persisted check-in ID and the same stable Cardano ticket identity. Re-read authoritative ownership and redemption state, honor the admission window and enforce the agreed resale restrictions. Agree with the Cardano teammate on the admission user token mapping, the validator's authorization and required transaction witnesses, and how to prevent ownership changes during admission. Wallet authorization of a QR signature supplies no Cardano transaction witness. Burning or spending the attendee's ticket requires the agreed contract authorization. [CIP-68](https://cips.cardano.org/cip/CIP-0068)

Persist the intended submission, transaction identifier, and uncertain outcomes. Reconcile lost acknowledgements with canonical Cardano state before retrying. Mark admission confirmed only at the required chain confirmation depth. Any release or retry decision must follow authoritative redemption reconciliation. A local database constraint serializes local reservations. It cannot make a SQLite write and a Cardano transaction one atomic operation. Cardano ownership can still change after the provider read and before redemption.
