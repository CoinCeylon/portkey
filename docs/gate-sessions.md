# Wallet-authorized gate sessions

A gate session binds an attendee's Cardano payment key and a locally generated temporary Ed25519 public key to one Cardano ticket. The ticket identity is the operator-configured Shelley genesis hash, the 28-byte policy ID and the exact asset name bytes of the admission user token. A confirmed Midnight permit or relay authorization provides no Cardano ownership evidence. [CIP-68](https://cips.cardano.org/cip/CIP-0068)

## HTTP contract

All routes are under `/api/v1/events/{eventId}/gate-sessions`. Every route requires the attendee's login cookie. POST and DELETE also require the configured Origin and the session's `X-CSRF-Token`. Both POST bodies use JSON.

| Method and suffix | Body and result |
| --- | --- |
| `POST /challenge` | `{"policyId":"<56 hex>","assetNameHex":"<0 to 64 hex>","addressHex":"<raw address hex>","temporaryPublicKey":"<64 hex>"}` → 200 wallet challenge |
| `POST` | `{"challengeId":"<64 hex>","signature":"<COSE_Sign1 hex>","key":"<COSE_Key hex>"}` → 201 gate session |
| `GET /{gateSessionId}` | No body → 200 gate session with its local status |
| `DELETE /{gateSessionId}` | No body → 204, including repeated revocation while the session row exists |

Example challenge and activation responses, with abbreviated hex placeholders for readability.

```json
{
  "challengeId": "<32-byte nonce hex>",
  "addressHex": "<exact raw wallet address hex>",
  "payloadHex": "<exact UTF-8 challenge bytes as hex>",
  "expiresAtUnixMs": 1798884600000
}
```

```json
{
  "gateSessionId": "<32-byte session ID hex>",
  "ticket": {
    "destinationGenesisHash": "<32-byte Cardano genesis hash hex>",
    "policyId": "<28-byte policy ID hex>",
    "assetNameHex": "00415aff00"
  },
  "eventId": "a18cf5b5-3a7d-4006-a09f-e66174cec635",
  "tierId": "611d0d97-91ea-4e49-9825-b4e8994d4335",
  "temporaryPublicKey": "<32-byte key hex>",
  "createdAtUnixMs": 1798884300000,
  "expiresAtUnixMs": 1798885200000,
  "state": "active"
}
```

Asset names are lowercase hex with even length, including the empty name where the configured policy permits it. The server validates the configured policy. The request schema has no network field. Address hex must represent a supported Shelley testnet payment-key address. The address tag is shared across Cardano testnets, so the signed genesis hash identifies the intended network separately. [CIP-19](https://cips.cardano.org/cip/CIP-0019#binary-format)

| HTTP | Error codes |
| --- | --- |
| 400 | `INVALID_REQUEST` for malformed or extra fields. `GATE_TEMPORARY_KEY_INVALID` for an invalid Ed25519 point or reuse of the wallet payment key. |
| 401 | `UNAUTHENTICATED`, including when the login expires or is revoked during ownership lookup. |
| 403 | `CSRF_INVALID`, `ORIGIN_FORBIDDEN`, `WALLET_ADDRESS_MISMATCH`, `WALLET_PROOF_INVALID`, or `WALLET_CHALLENGE_INVALID`. |
| 404 | `EVENT_NOT_FOUND`, `GATE_TICKET_NOT_FOUND`, or `GATE_SESSION_NOT_FOUND`. Sessions in another login or event also return 404. |
| 409 | `GATE_ADMISSION_CLOSED`, `GATE_ROUTE_MISMATCH`, `GATE_TICKET_SCOPE_MISMATCH`, `GATE_TICKET_INELIGIBLE`, `GATE_SESSION_CHANGED`, `GATE_SESSION_ACCOUNT_MISMATCH`, or `WALLET_CHALLENGE_REPLAYED`. |
| 410 | `WALLET_CHALLENGE_EXPIRED`. Request a new challenge. |
| 413, 415 | `BODY_TOO_LARGE` over 32 KiB, or `JSON_REQUIRED`. |
| 429 | `GATE_RATE_LIMITED` includes `Retry-After`. `WALLET_CHALLENGE_ATTEMPTS_EXHAUSTED` requires a new challenge. |
| 503 | `GATE_OWNERSHIP_UNAVAILABLE`, `GATE_OWNERSHIP_INVALID`, `GATE_OWNERSHIP_STALE`, `GATE_SESSION_CAPACITY`, or `WALLET_CHALLENGE_CAPACITY`. |

## Ownership provider

The [provider contract](../apps/backend/src/ticket-ownership.ts) is `readTicket(ticket, signal)`. It accepts an exact `CardanoTicketIdentity` and an abort signal. It returns one of the following.

- `found` returns the same ticket identity, authoritative event and tier UUIDs, a current owner payment key hash or `null`, and an admission status. Allowed status values are `admissible`, `ineligible`, `redeemed`, `cancelled` and `resale_locked`.
- `unknown` returns the queried ticket identity and an authoritative observation of absence.
- `unavailable` indicates the provider could not establish authoritative state.

Positive and negative observations carry `blockHeight`, `blockHash`, and `observedAtUnixMs`. The provider must verify the configured chain, read the correct canonical Cardano state according to its finality policy, and attest to a fresh view. The wall-clock timestamp records when the provider verified the observation. A recent timestamp on a stale or disconnected indexer does not satisfy the contract. The backend allows up to 30 seconds of observation age, rejects future timestamps and malformed or mismatched data, and imposes a three-second read timeout. Activation rejects a point below the challenge observation or an inconsistent hash at the same height.

The app accepts trusted in-process configuration through `createApp({ …, gateSessions: { route, ownershipProvider } })`, where `route` contains `destinationGenesisHash` and `policyId`. The existing server starts without a production Cardano adapter, so gate challenge creation and activation return `503 GATE_OWNERSHIP_UNAVAILABLE`. Synthetic adapters are confined to isolated tests.

Before enabling the feature, obtain the Cardano testnet chain identity and magic, agreed policy ID, exact CIP-68 admission user-token mapping to event and tier UUIDs, and authoritative rules for unique ownership, resale locks, cancellation, and redemption. The adapter must verify the user token's existence and unique ownership and exclude reference NFTs, unsupported ownership credentials and invalid assets. Portkey does not assume an asset name prefix, NFT label, display ID or transaction hash for admission. [CIP-68](https://cips.cardano.org/cip/CIP-0068)

## Lifecycle and privacy

1. The backend checks the event's admission window from its configured start and end times and reads the ticket. General and student tickets both use the ownership provider. Catalog visibility and Midnight purchase readiness are independent of admission.
2. The server issues a five-minute challenge through the shared wallet challenge module. Its exact UTF-8 JSON BLOB uses domain `portkey:wallet-challenge`, version 1 and purpose `gate-session-activate`. The random 32-byte nonce identifies the challenge and is bound server-side to the originating login. The envelope includes creation and expiry in Unix milliseconds, the wallet address and payment hash, and the configured Cardano genesis. The sorted context contains `assetNameHex`, `blockHash`, `blockHeight`, `eventId`, `policyId`, `predecessor`, `temporaryPublicKey` and `tierId`. The predecessor is a digest of the prior session ID when one exists. A purchase proof uses its own purpose and context.
3. The server verifies the exact CIP-30 signature and repeats the asynchronous ownership read before starting its SQLite write transaction. Inside the transaction it rechecks admission timing, tier, ownership observation age, login and challenge. Challenge consumption, any prior session's revocation, and insertion commit together. A failed write rolls them all back. A unique index permits at most one unrevoked session per exact ticket. [SQLite unique partial indexes](https://www.sqlite.org/partialindex.html)
4. A fresh challenge can replace the current session for the same account. If authoritative ownership changed, the new owner can replace it after signing from the new wallet. While the previous login remains valid, a different account using the same wallet cannot replace that session. If another activation changes the current session after a challenge was issued, obtain a new challenge. A consumed proof returns `WALLET_CHALLENGE_REPLAYED`.
5. A gate session expires at the earliest of 15 minutes, login expiry, or the event end. An event schedule edit revokes its outstanding sessions. Logout removes linked sessions. GET and DELETE are restricted to the originating login. GET describes local state as `active`, `expired`, `revoked` or `invalidated`. Local status does not determine current on-chain ownership.

| Operation | Per account per minute | Per connected IP per minute |
| --- | ---: | ---: |
| Issue challenge | 10 | 120 |
| Activate | 12 | 120 |
| Read status | 30 | 180 |
| Revoke | 10 | 60 |

SQLite persists quotas in fixed windows. IP quotas use the connected peer. Behind a reverse proxy, its clients share a quota. Each wallet challenge allows five invalid signature attempts. Expired gate session rows are pruned on activation and revocations are retained up to their original expiry and cleanup. The gate session table is capped at 10,000 rows. A pruned session returns 404.

The database stores the temporary public key, owner payment key hash, and the necessary ticket, event, login and observation fields. Account association is through the login's hashed token and user ID join. The challenge contains public ticket bindings and omits account email and login credentials. API request logs omit URL and body data. Consider the database and backups sensitive because ticket holdings can be associated with logins while the rows exist.

## Frontend sequence

Get the exact user-token asset identity and the raw Cardano payment address. Generate a separate Ed25519 key pair locally, request the challenge, and sign the exact server bytes with the wallet. For supporting browsers, use a non-exportable private `CryptoKey` and keep it in tab memory until expiry, logout, or revocation. Keep the key out of application logs and shared storage. A page reload can request a fresh challenge and replace the old session. [Web Crypto key generation](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/generateKey) · [CIP-30 signData](https://cips.cardano.org/cip/CIP-0030#apisigndataaddr-address-payload-bytes-promisedatasignature)

```ts
const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
const publicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
const temporaryPublicKey = Array.from(publicBytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const base = `${apiOrigin}/api/v1/events/${eventId}/gate-sessions`;
const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken };

async function post<T>(url: string, body: object): Promise<T> {
  const response = await fetch(url, { method: 'POST', credentials: 'include', headers, body: JSON.stringify(body) });
  if (!response.ok) throw await response.json();
  return response.json() as Promise<T>;
}

const challenge = await post<CardanoWalletChallenge>(`${base}/challenge`, {
  policyId, assetNameHex, addressHex: walletPaymentAddressHex, temporaryPublicKey,
});
const { signature, key } = await walletApi.signData(challenge.addressHex, challenge.payloadHex);
const gateSession = await post<GateSessionInfo>(base, { challengeId: challenge.challengeId, signature, key });
// Keep keys.privateKey client-side for B7.2a.
```

## B7.2a handoff

The [shared types](../packages/shared-types/gate-session.ts) define session information and a proposed version 1 rotating QR payload. The intended signing bytes are UTF-8 JSON with no added whitespace and this fixed array order.

```ts
JSON.stringify([
  'portkey:gate-qr', 1, gateSessionId, ticket.destinationGenesisHash, ticket.policyId,
  ticket.assetNameHex, eventId, timeSlot, expiresAtUnixMs,
])
```

Use canonical lowercase hex identifiers and integer Unix millisecond times. Set `timeSlot = Math.floor(nowUnixMs / 30_000)` and cap QR expiry at the end of that slot and the gate session expiry. The QR carries a lowercase hex Ed25519 signature of those bytes from the temporary private key. The backend's `getActive(eventId, gateSessionId)` returns the temporary verification key and stored ownership evidence only for locally active sessions. It must be combined with authenticated scanner authorization and a fresh authoritative ticket and redemption check at admission.

A gate-session ID is a reference. A copied QR may remain usable during its validity window until authoritative single-use admission is enforced. Ownership, resale state and redemption may change after activation. QR signing, verification, check-in, real wallet interoperability and on-chain admission are outside this milestone.
