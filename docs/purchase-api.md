# B5.3 purchase authorization API

Express queues owner registration requests, reports finalized Midnight registration, and calls the B5.2 relay for student purchase authorization. The [OpenAPI document](../apps/backend/openapi.json) defines exact JSON schemas, authentication and signed response examples.

## Registration lifecycle

1. The organiser creates an event and its tiers through the existing event API. Listing controls the public catalog independently of Midnight registration.
2. The owner posts `{}` to `/api/v1/events/{eventId}/chain-registration`. This pins the operator-configured Midnight source and snapshots the persisted UUIDs and student eligibility flags. All event and tier settings freeze at this point. Catalog visibility remains editable.
3. The operator runs `npm --prefix apps/backend run event:register -- "$event_id"` with the same SQLite path as Express. The CLI verifies the source genesis, B5.1 contract version and issuer commitment. With the complete Cardano configuration, the operator first pins the source, destination genesis and policy, and relay verification key in the application database. The issuer registers the event and all snapshotted tiers, including the `false` eligibility flag for general tiers.
4. The operator can repeat the command. It persists acknowledged transaction IDs and inspects canonical finalized state before every submission. An unknown submission can reconcile from state. If still absent, the operator waits out the transaction TTL and finality allowance before resubmission. An acknowledged ID may be absent after a lost response. A conflicting finalized tier flag moves the event to `conflict`.
5. The event only becomes `registered` after all event and tier settings match at one finalized block. `chainStatus` mirrors `unregistered`, `pending`, `unavailable`, `conflict` or `registered`. A listed student tier with finalized registration, a matching credential deployment and a pre-existing, matching route pin is purchase-ready. Authorization also requires a live finalized read.

Use one authoritative B5.1 deployment for student issuance, event registration, student claims and permit reads. The owner request checks the SQLite credential deployment pin. The operator and relay check it again before enabling or issuing purchases. A B4 database pinned to another deployment stays on B4. The relay checks the registration for managed events even if the operator invokes the relay CLI against the application DB. Cardano must pin the same source and destination. Keep one operator command active at a time when registrations share the same Midnight fee wallet.

## Endpoints and curl

All paths are under `/api/v1` and require the existing session cookie. POST requires JSON, the configured Origin and CSRF header. Use the [backend login example](../apps/backend/README.md#curl-examples) to obtain `jar`, `csrf`, `origin` and `api`.

| Method and path | Purpose |
| --- | --- |
| `POST /events/{eventId}/chain-registration` | Owner queues registration with `{}` |
| `GET /events/{eventId}/chain-registration` | Read lifecycle, source and transaction evidence |
| `GET /events/{eventId}/tiers/{tierId}/purchase-readiness` | Read student-tier purchase readiness |
| `POST /events/{eventId}/tiers/{tierId}/purchase-authorizations` | Submit `{"permitId":"<64 lowercase hex characters>"}` |
| `GET /events/{eventId}/tiers/{tierId}/purchase-authorizations/{permitId}` | Recover an existing authorization |

```bash
registration="$api/events/$event_id/chain-registration"
tier="$api/events/$event_id/tiers/$tier_id"
curl -fsS -b "$jar" -H "Origin: $origin" -H "X-CSRF-Token: $csrf" \
  -H 'Content-Type: application/json' -d '{}' "$registration"
curl -fsS -b "$jar" -H "Origin: $origin" "$registration"
curl -fsS -b "$jar" -H "Origin: $origin" "$tier/purchase-readiness"
jq -nc --arg permitId "$permit_id" '{permitId:$permitId}' |
  curl --fail-with-body -sS -b "$jar" -H "Origin: $origin" -H "X-CSRF-Token: $csrf" \
    -H 'Content-Type: application/json' --data-binary @- "$tier/purchase-authorizations"
curl --fail-with-body -sS -b "$jar" -H "Origin: $origin" "$tier/purchase-authorizations/$permit_id"
```

A ready response includes the event and tier IDs, `studentOnly: true`, `registrationState: "registered"`, `purchaseReady: true` and `reason: null`. The purchase-ready state is separate from catalog listing. A signed response has `state: "authorized"`, the `authorization` object from the [258-byte wire specification](purchase-permits.md#cardano-handoff), `verificationKey` as 64 lowercase hex characters, `signature` as 128 lowercase hex characters, and `finalizedBlock` with height and lowercase hash. The envelope key and block are unsigned metadata. The builder verifies with the policy's configured key. See the complete [OpenAPI example](../apps/backend/openapi.json) and [signed test vector](../tests/purchase-authorization-v1.fixture.json).

| HTTP | Purchase response or error codes |
| --- | --- |
| 200 | `authorized`. Authorization is ready to use in a Cardano mint attempt. |
| 202 | `pending`, with `PERMIT_NOT_FINALIZED` or `AUTHORIZATION_NOT_ISSUED`. An unknown permit and an unfinalized permit both look absent at the verified snapshot. |
| 400 | `INVALID_REQUEST`, including malformed IDs or extra submission fields. |
| 401, 403 | `UNAUTHENTICATED`, `CSRF_INVALID` or `ORIGIN_FORBIDDEN`. |
| 404 | `EVENT_NOT_FOUND` or `TIER_NOT_FOUND`. Drafts are visible to owners only. |
| 409 | `REGISTRATION_NOT_READY`, `TIER_NOT_STUDENT_ONLY`, `EVENT_NOT_LISTED` or `PERMIT_MISMATCH` or `FIXTURE_PURCHASE_INPUT`. |
| 410 | `expired` with `AUTHORIZATION_EXPIRED`. The original record is retained. Requests for the matching saved authorization can report expiry during a Midnight outage. |
| 503 | `unavailable`, with `PURCHASES_DISABLED`, `ROUTE_MISMATCH`, `MIDNIGHT_UNAVAILABLE`, `ROUTE_CONFLICT` or `AUTHORIZATION_CORRUPT`, `ROUTE_NOT_PINNED` or `CREDENTIAL_DEPLOYMENT_MISMATCH`. |

Registration POST also returns `REGISTRATION_DISABLED` (503) or `REGISTRATION_SOURCE_CONFLICT` / `CREDENTIAL_DEPLOYMENT_MISMATCH` (409). Editing frozen settings or deleting a queued event returns `EVENT_SETTINGS_FROZEN` (409). Ordinary API errors use an `error` object with a request ID. Purchase lifecycle responses have a top-level state and, where applicable, a code.

## Student purchase sequence

1. Sign in and read `GET /api/v1/students/credential`. Require `state: "confirmed"` and compare `deployment` to the network, genesis hash and address from the event registration endpoint. Existing B4 credential databases remain pinned to B4. Use an isolated B5.1 issuer and application database for this demonstration.
2. Check the student tier's purchase readiness and get the buyer's 28-byte Cardano payment verification key hash from the wallet.
3. Run the [separate student CLI](student-eligibility.md#student-client-and-http-api) with `claim-managed <private-file> <contract-address> <event-uuid> <tier-uuid> <buyer-hash>` and the dedicated loopback student prover. Export the three public `PORTKEY_RELAY_SOURCE_*` values from the event registration and set `PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT` to the confirmed credential status value. The CLI checks those values against the node before proving. The student secret and membership path stay outside Express. The demonstration uses the CLI for proving.
4. POST only the public permit ID in the JSON body. A 202 indicates the permit is not finalized or that no authorization has been saved. After an ambiguous response, GET the authorization. Retry POST for `AUTHORIZATION_NOT_ISSUED`. Repeated successful requests return the same unexpired authorization.
5. Pass the signed envelope to the Cardano builder. Require the bound buyer to sign and receive the ownership output. Verify destination, event, tier, one-ticket quantity and expiry, and atomically consume the replay identity on Cardano. A failed mint can retry before expiry with the same authorization. Renewal awaits authoritative Cardano consumption checks. An expired authorization is terminal for this release. Do not start a new Midnight claim to work around expiry.

A session authenticates the API caller. Cardano establishes wallet ownership. Any session with a public permit ID may access its buyer-bound authorization for a listed ready event. The authorization table contains public purchase bindings without student account IDs or institutional emails. The backend can still correlate an authenticated request with the permit while handling it. Request logging omits URLs and bodies. The relay relies on trusted Midnight node and indexer state, and the Cardano validator trusts the configured relay key. A purchase succeeds when Cardano confirms the mint. The relay database cannot replace Cardano's single-use enforcement.

## Configuration and Cardano teammate inputs

Express uses `DATABASE_PATH` for registration and authorization. Migration 005 adds registration tables. Express and both operator commands load the same `apps/backend/.env` by default. They share `DATABASE_PATH` and the same source, Cardano route and relay key configuration. The managed relay rejects a separate `PORTKEY_RELAY_DB_PATH`. Use a separate database and port for a demo with B5.1 student issuance. Keep the original B4, database and SMTP configuration for the current instance.

| Variable | Required value |
| --- | --- |
| `PORTKEY_RELAY_SOURCE_NETWORK` | `undeployed1` for the existing local Ledger 9 setup |
| `PORTKEY_RELAY_SOURCE_GENESIS_HASH` | Approved 32-byte Midnight genesis hash |
| `PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS` | Approved 32-byte B5.1 contract address |
| `PORTKEY_RELAY_DESTINATION_GENESIS_HASH` | Teammate-provided Cardano testnet Shelley genesis hash |
| `PORTKEY_RELAY_DESTINATION_POLICY_ID` | Teammate-provided 28-byte testnet minting policy ID |
| `PORTKEY_RELAY_SIGNING_KEY_FILE` | Owner-only Ed25519 PKCS#8 PEM file. See the [relay setup](purchase-relay.md#operator-setup). |
| `PORTKEY_PURCHASE_VERIFICATION_KEY` | Raw 32-byte public key configured in the Cardano validator. Verify it using `npm --prefix apps/backend run relay -- public-key`. |
| `PORTKEY_RELAY_TTL_MS` | Optional lifetime in milliseconds, default 900000 |
| `PORTKEY_EVENT_ISSUER_SECRET_HEX` | Operator only. Issuer secret for the configured B5.1 deployment. |
| `PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED` | Operator and local student demo only. Official public development wallet fixture. |

Set `PORTKEY_MIDNIGHT_CONTRACT_ADDRESS` for student issuance to the same B5.1 address as `PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS`. Registration can finish with the source alone. Before enabling purchases, run the registration command with the full Cardano and relay settings to pin that route, including when recovering an event registered before the pin existed. An existing pin cannot switch to a new route. The app defers wallet access until issuance needs it. During optional blockchain failures, ordinary login, catalog and event management remain available. A missing or unusable relay disables purchase authorization. Export the shared settings for Express and the CLI. For an isolated instance, explicitly export the test settings for all three commands. Use a separate database and port for that instance. Supply the event issuer secret separately to the CLI. Reproduce the integration with `npm --prefix apps/backend run test:purchases:devnet`, the development wallet and the separate student prover.

Obtain the actual Cardano testnet name, testnet magic, Shelley genesis hash, minting policy ID, agreed relay verification key, event/tier asset mapping and on-chain replay mechanism from the teammate. Use the actual buyer wallet payment key hash, agreed testnet route and a privately generated relay key for the final purchase. The managed path rejects the published demo buyer hashes, destination values and relay key. Submit the real mint through the Cardano builder and wait for chain confirmation.

## December 11, 2026 original B5.3 regression evidence

The original live test used an isolated SQLite database, directly registered a synthetic credential through the issuer, and signed for a synthetic Cardano destination. The existing node, indexer and both proof servers served the run. The managed purchase path now rejects the published demo destination, buyer hash and verification key shown in this historical envelope.

- Fresh B5.1 contract `33830734521a67485347f953841c7572f22581b2c52de6760b9575d049760cd8`, deployed at block 10468, transaction `005eb7efc1e2d9ec742ad53681f48a4d4473c60bfdc4be109646d7b27546963e22`.
- Synthetic credential registered at block 10471, transaction `006dda4fb560aafd7a7e8a81995842be8784e606cee76836b4a19c8f9042d9ccc0`.
- Backend event `aef1acad-5c60-4705-ba54-edcf9213918c` and both eligibility flags were independently observed in finalized block 10507, hash `32ae359d1e43b35d35302a1dec126e1e6d99e08f8ed07c5e060f6b4e75b7cbdb`.
- The separate student process's claim succeeded at block 10515, transaction `000a339b2bd5dc17214804f094da4b89cde53daeec7022465a69a977c3d179de21`. The API authorized permit `9496e4a3aa88a1f378702211e9721a0eb61f1d1fc90d0a9f5ed6d30b912551f9` from finalized block 10515, hash `3f5b0cf7fba085fa929a02193d917258a06b32049dcfa8aa67f1de5f619c1a5b`.
- Web Crypto accepted the signature over the 258-byte message. Python independently reconstructed the bytes and verified the signature. After reopening SQLite in a new Express instance, GET recovered the identical authorization and the database contained one authorization row.

| Registration target | Kind | Recorded Midnight transaction ID |
| --- | --- | --- |
| 98afdc56-a7b7-4c00-b564-6089c485e166 | General tier | `004a20618bf6d39b58fd56860cb46673df84565997949305632f1a0eba9ce0876d` |
| d0e718ce-d1f6-47fb-802c-739684fb54c2 | Student tier | `0029f35d992656eb4cd57c70d2bcc51edca16898bdc678a690c24328d8b6600742` |
| Event registration | Event | `007fca87df6b7122cda5b2be0d9a06b17643a0b445195abeb59050bf6b9dec2a8a` |

The returned public authorization envelope used the local test key and a synthetic destination.

```json
{
  "state": "authorized",
  "authorization": {
    "sourceGenesisHash": "9bfc84eb42031c2406bb0eda8d3a397a4f81744b7124337a267205784b45cd9c",
    "sourceContractAddress": "33830734521a67485347f953841c7572f22581b2c52de6760b9575d049760cd8",
    "permitId": "9496e4a3aa88a1f378702211e9721a0eb61f1d1fc90d0a9f5ed6d30b912551f9",
    "protocolVersion": 1,
    "eventId": "aef1acad-5c60-4705-ba54-edcf9213918c",
    "tierId": "d0e718ce-d1f6-47fb-802c-739684fb54c2",
    "buyerPaymentKeyHash": "11111111111111111111111111111111111111111111111111111111",
    "quantity": 1,
    "destinationGenesisHash": "909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaf",
    "destinationPolicyId": "b0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacb",
    "expiresAtUnixMs": "1797009101095"
  },
  "signature": "b2de0f727e783ebec82eb2715059034667a8b1f739f1ce2839c2ba34c2eb5fd8dcf79f3c79305557ed2c24afe32c26bb2cf73c386af2f28cc93bec2db8696305",
  "verificationKey": "7c6a8c31644689c63e188e15374ea84527b8b3fa0733b8a264fad01eac49fcea",
  "finalizedBlock": {
    "height": 10515,
    "hash": "3f5b0cf7fba085fa929a02193d917258a06b32049dcfa8aa67f1de5f619c1a5b"
  }
}
```

Local regression checks passed 40 backend tests, 23 Compact tests, the counter test and strict TypeScript checks. Both proof servers were checked by the operator and student wallets, respectively. Successful on-chain registration and claim show real proof generation and Ledger 9 verification. The integration ended at relay signature verification and recovery.

## Independent-review regression

- The isolated Ledger 9 rerun deployed contract `42a10563a733cb07db0a0b73adbca060156dec48551e4c356497c79b3a0d463d` at block 10643 and registered the synthetic credential on that contract at block 10650. The same contract served event registration, the managed student claim and the relay's finalized read.
- The operator pinned the route and verification key before any authorization row existed. Midnight finalized event and tier registration at block 10679. The managed claim for permit `e8baa96faee754d6b73f86965e6667903605cc19e99b88b24fb260b4e5e8c440` succeeded in transaction `0001e3f6c2fb3ca4a517ac6cc908e10f5a29da82977744d21a005ac738cd110c88` at block 10691.
- HTTP authorization, managed operator CLI recovery and HTTP recovery after restart returned the same authorization and expiry from one SQLite database. Web Crypto and an independent Python reconstruction verified the signature over the same 258 bytes.
- All 42 backend tests and strict TypeScript checks passed. The tests cover a mismatched credential deployment, a missing or changed route pin, frozen settings before and after finalization, rejection of the published demo buyer, policy and key, ordinary login and listing with an unavailable relay, and terminal expiry without a Midnight read.
- This was a regression with isolated data, a fresh test key and a synthetic destination. The final Cardano purchase still requires the actual buyer wallet, agreed Cardano deployment and relay verification key.


