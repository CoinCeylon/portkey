# Signed rotating gate QR codes

An activated [gate session](gate-sessions.md) authorizes a temporary Ed25519 public key for one Cardano admission user token. The attendee signs each QR locally. The server verifies the QR, current scanner permissions, and fresh Cardano ownership. A successful verification is reported as `verified_not_admitted`.

## Version 1 encoding

The signing message is the UTF-8 encoding of a compact JSON array of nine fields in the exact order below. The QR text is a compact JSON array of those same fields followed by the signature. Delimiters have no spaces, and the text has no trailing newline or byte order mark. [JSON RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html)

| Position | Field | Representation |
| ---: | --- | --- |
| 1 | Domain | String `portkey:gate-qr` |
| 2 | Version | Integer `1` |
| 3 | Gate session ID | 32 bytes in lowercase hex |
| 4 | Cardano destination genesis hash | 32 bytes in lowercase hex |
| 5 | Minting policy ID | 28 bytes in lowercase hex |
| 6 | Exact ticket asset name | 0 to 32 bytes in lowercase hex, preserving leading zeroes |
| 7 | Event ID | Canonical lowercase UUID |
| 8 | Time slot | Nonnegative safe integer in base 10 |
| 9 | Exclusive QR expiry | Positive safe integer Unix milliseconds in base 10 |
| 10 | Signature | In the QR text only. 64 raw Ed25519 signature bytes in lowercase hex. |

```ts
const signingFields = [
  'portkey:gate-qr', 1, gateSessionId, destinationGenesisHash, policyId,
  assetNameHex, eventId, timeSlot, expiresAtUnixMs,
];
const signingBytes = new TextEncoder().encode(JSON.stringify(signingFields));
const qrText = JSON.stringify([...signingFields, signatureHex]);
```

The encoder and decoder live in the [browser SDK](../packages/sdk/gate-qr.ts). The decoder caps input at 512 ASCII bytes and requires it to match the canonical re-encoding byte for byte. Whitespace, JSON escapes, alternate number spellings, extra fields and key material in the QR are rejected. The backend verifies strict Ed25519 over the signing bytes with the session's stored public key. The signature is raw Ed25519. The QR has no COSE envelope and carries no login, student or private key data. [Ed25519 RFC 8032](https://www.rfc-editor.org/rfc/rfc8032.html#section-5.1)

The [public fixture](../tests/gate-qr-v1.fixture.json) contains a 420-byte QR, its exact signing bytes, and the corresponding synthetic public key. Python serialized the array and PyNaCl signed it from a deterministic test-only key. Node reconstructs the bytes and independently verifies the signature.

## Rotation and expiry

For a Unix clock in milliseconds, `timeSlot = Math.floor(nowMs / 30_000)`. Slot `n` starts at `n * 30_000` and ends at `(n + 1) * 30_000`. The server accepts a QR from slot start until its exclusive expiry. Expiry must be greater than slot start and at most the earlier of slot end and gate-session expiry. The first slot can start before activation. Verification still requires an already active gate session.

Server time is authoritative. Clock tolerance is zero in both directions. A future slot fails even 1 ms before its boundary. An expired QR fails at the expiry timestamp, including while an ownership read is in flight. Clients should use a synchronized clock, refresh at the anchored boundaries, and clear the displayed QR when it expires. An event end, logout, revocation or replacement can end a session before the browser's expected timeout.

## Scanner API

`POST /api/v1/events/{eventId}/gate-qr/validate` accepts the exact text retrieved from the camera. Include the configured Origin, authenticated session cookie and `X-CSRF-Token`. Gate-restricted scanners must explicitly send their assigned gate. Event owners and event-wide scanners may omit it.

```json
{"qr":"<exact scanner text>","gate":"north"}
```

A 200 response contains only the validation result.

```json
{"state":"verified_not_admitted"}
```

The server first checks scanner rights, slot timing, active gate session, exact event and ticket binding, and signature. It then uses the [Cardano ownership provider](gate-sessions.md#ownership-provider) to read the exact admission user token. It checks the current owner, authoritative event and tier, and admissibility, including redemption, cancellation and resale state. It requires a canonical observation no older than 30 seconds and at least as recent in chain position as the activation observation. The provider read times out after three seconds. The server then rechecks the scanner login and assignment, gate session, event window, QR time and observation freshness. The default server requires a real Cardano adapter before successful validation. [CIP-68](https://cips.cardano.org/cip/CIP-0068)

| HTTP | Error codes |
| --- | --- |
| 400 | `INVALID_REQUEST` for malformed request fields, `GATE_QR_INVALID` for a malformed, noncanonical or unsupported QR, or `GATE_QR_LIFETIME_INVALID` for an invalid expiry. |
| 401 | `UNAUTHENTICATED` includes an invalid scanner login during the ownership lookup. |
| 403 | `ORIGIN_FORBIDDEN`, `CSRF_INVALID`, `SCANNER_FORBIDDEN`, `SCANNER_GATE_REQUIRED` or `GATE_QR_SIGNATURE_INVALID`. |
| 404 | `GATE_TICKET_NOT_FOUND` when the authoritative provider observes the asset is absent. |
| 409 | `GATE_QR_NOT_YET_VALID`, `GATE_SESSION_INACTIVE`, `GATE_QR_SCOPE_MISMATCH`, `GATE_TICKET_SCOPE_MISMATCH`, `GATE_TICKET_INELIGIBLE` or `GATE_TICKET_OWNER_CHANGED`. |
| 410 | `GATE_QR_EXPIRED`. Scan the next code. |
| 413, 415 | `BODY_TOO_LARGE` for a JSON request over 32 KiB or `JSON_REQUIRED`. |
| 429 | `GATE_QR_RATE_LIMITED` with `Retry-After`. |
| 503 | `GATE_OWNERSHIP_UNAVAILABLE`, `GATE_OWNERSHIP_INVALID` or `GATE_OWNERSHIP_STALE`. |

The persistent limits are 60 requests per account and 300 per connected IP in each one-minute window. The IP scope is the connected peer. A reverse proxy's clients share that peer's quota. Quotas apply before signature and Cardano verification. The service records rate-limit counters only. It leaves gate sessions, ticket entitlement, redemption and admission data untouched.

## Frontend handoff

Replace the demo `GateQrModal` payload with `signGateQr` from the SDK. Use the `GateSessionInfo` from [activation](gate-sessions.md#frontend-sequence) and the temporary private `CryptoKey` kept in browser memory. The helper returns the exact QR text and its exclusive expiry. It returns `null` if the session ended or the code expired while Web Crypto was signing. [Web Crypto sign](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign)

```ts
// Render this string as the QR value. Keep the temporary private key in attendee memory.
const result = await signGateQr(gateSession, keys.privateKey);
setQrText(result?.qr ?? null);
```

At each slot boundary, clear the previous QR and call the helper again. Compute the next boundary as `(Math.floor(Date.now() / GATE_QR_SLOT_MS) + 1) * GATE_QR_SLOT_MS` and schedule the earlier of that time and session expiry. Clear the display at the returned QR expiry, cancel the timer on unmount, and stop signing when the session expires or is revoked. If a signing call crosses a slot boundary, immediately retry in the new slot while the session is active.

Replace the scanner simulation and its `recordScan` call with the validation request. Use the event and gate selected from the backend scanner assignment. Let the server decide whether the selected gate is authorized.

```ts
const response = await fetch(`${apiOrigin}/api/v1/events/${eventId}/gate-qr/validate`, {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
  body: JSON.stringify({ qr: scannerText, gate: selectedGate }),
});
const verdict = await response.json();
if (response.ok && verdict.state === 'verified_not_admitted') {
  showStatus('QR verified. Admission has not been recorded.');
}
```

## B7.2b admission handoff

Repeated validation can succeed while a QR remains valid. A screenshot or photograph can preserve the same signed text during that window. No validation result grants admission, reserves a ticket, marks redemption or creates a check-in.

The later admission endpoint must pass the scanned text through `createGateQrValidator(...).validate` again. Its trusted scanner callback must re-read the authenticated login. The validator returns the exact ticket identity, tier and Cardano observation, with a synchronous `recheckLocal()` to run inside the admission write transaction after the asynchronous ownership read. Do not accept verification state, timestamps or ownership evidence from an earlier client response.

Enforce atomic uniqueness by the Cardano genesis hash, policy ID and exact asset name. The gate session ID and time slot change independently of the ticket. Cardano ownership can change between the authoritative read and a local check-in, and a pair of owner snapshots cannot prove continuous ownership between them. Coordinate admission with resale restrictions and authoritative Cardano redemption to address that race.
