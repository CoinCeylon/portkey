# Purchase authorization API

Express queues owner registration requests, reports finalized Midnight registration, and calls the relay for student purchases after verifying Cardano wallet consent. The [OpenAPI document](../apps/backend/openapi.json) defines exact JSON schemas, authentication and signed response examples.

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
| `POST /events/{eventId}/tiers/{tierId}/purchase-authorizations/challenge` | Submit `{"permitId":"<64 lowercase hex>","addressHex":"<raw lowercase hex>"}` |
| `POST /events/{eventId}/tiers/{tierId}/purchase-authorizations` | Submit `{"permitId":"…","challengeId":"…","signature":"…","key":"…"}` |
| `GET /events/{eventId}/tiers/{tierId}/purchase-authorizations/{permitId}` | Recover an existing authorization |

```bash
registration="$api/events/$event_id/chain-registration"
tier="$api/events/$event_id/tiers/$tier_id"
curl -fsS -b "$jar" -H "Origin: $origin" -H "X-CSRF-Token: $csrf" \
  -H 'Content-Type: application/json' -d '{}' "$registration"
curl -fsS -b "$jar" -H "Origin: $origin" "$registration"
curl -fsS -b "$jar" -H "Origin: $origin" "$tier/purchase-readiness"
jq -nc --arg permitId "$permit_id" --arg addressHex "$address_hex" '{permitId:$permitId,addressHex:$addressHex}' |
  curl --fail-with-body -sS -b "$jar" -H "Origin: $origin" -H "X-CSRF-Token: $csrf" \
    -H 'Content-Type: application/json' --data-binary @- "$tier/purchase-authorizations/challenge"

# Use the wallet to obtain wallet_signature and wallet_key from the challenge response.
jq -nc --arg permitId "$permit_id" --arg challengeId "$challenge_id" \
  --arg signature "$wallet_signature" --arg key "$wallet_key" '{permitId:$permitId,challengeId:$challengeId,signature:$signature,key:$key}' |
  curl --fail-with-body -sS -b "$jar" -H "Origin: $origin" -H "X-CSRF-Token: $csrf" \
    -H 'Content-Type: application/json' --data-binary @- "$tier/purchase-authorizations"
curl --fail-with-body -sS -b "$jar" -H "Origin: $origin" "$tier/purchase-authorizations/$permit_id"
```

A ready response includes the event and tier IDs, `studentOnly: true`, `registrationState: "registered"`, `purchaseReady: true` and `reason: null`. The purchase-ready state is separate from catalog listing. A signed response has `state: "authorized"`, the `authorization` object from the [258-byte wire specification](purchase-permits.md#cardano-handoff), `verificationKey` as 64 lowercase hex characters, `signature` as 128 lowercase hex characters, and `finalizedBlock` with height and lowercase hash. The envelope key and block are unsigned metadata. The builder verifies with the policy's configured key. See the complete [OpenAPI example](../apps/backend/openapi.json) and [signed test vector](../tests/purchase-authorization-v1.fixture.json).

The browser checks the signed bindings against the selected ticket, connected wallet and Cardano registry, and verifies the signature with the registry's configured relay key. It keeps the signed expiry as a decimal string through authorization and checks safe numeric conversion when building the Cardano transaction. Pending requests back off for up to 60 seconds per stage and honor `Retry-After` within that window. After a lost authorization response, the browser can recover the stored envelope by permit ID.

| HTTP | Purchase response or error codes |
| --- | --- |
| 200 | The challenge endpoint returns `challengeId`, `addressHex`, `payloadHex` and numeric `expiresAtUnixMs`. Submission and recovery return the signed `authorized` envelope. |
| 202 | `PERMIT_NOT_FINALIZED` means the permit was absent at the verified snapshot. GET can also return `AUTHORIZATION_NOT_ISSUED`. |
| 400, 413, 415 | `INVALID_REQUEST` for malformed or extra fields, `BODY_TOO_LARGE` for bodies over 32 KiB, or `JSON_REQUIRED`. |
| 401 | `UNAUTHENTICATED` includes a session revoked or expired while Midnight was being read. |
| 403 | `CSRF_INVALID`, `ORIGIN_FORBIDDEN`, `WALLET_ADDRESS_MISMATCH`, `WALLET_PROOF_INVALID` or `WALLET_CHALLENGE_INVALID` for an unknown challenge or a mismatched session, purpose or operation. |
| 404 | `EVENT_NOT_FOUND` or `TIER_NOT_FOUND`. Drafts are visible to owners only. |
| 409 | `REGISTRATION_NOT_READY`, `TIER_NOT_STUDENT_ONLY`, `EVENT_NOT_LISTED`, `PERMIT_MISMATCH`, `FIXTURE_PURCHASE_INPUT` or `WALLET_CHALLENGE_REPLAYED`. |
| 410 | `WALLET_CHALLENGE_EXPIRED` permits a new wallet challenge. `AUTHORIZATION_EXPIRED` is terminal for the permit's persisted authorization and can be reported during a Midnight outage. |
| 429 | `PURCHASE_RATE_LIMITED` includes `Retry-After`. `WALLET_CHALLENGE_ATTEMPTS_EXHAUSTED` requires a new challenge. |
| 503 | `PURCHASES_DISABLED`, `ROUTE_MISMATCH`, `MIDNIGHT_UNAVAILABLE`, `ROUTE_CONFLICT`, `AUTHORIZATION_CORRUPT`, `ROUTE_NOT_PINNED`, `CREDENTIAL_DEPLOYMENT_MISMATCH` or `WALLET_CHALLENGE_CAPACITY`. |

Registration POST also returns `REGISTRATION_DISABLED` (503) or `REGISTRATION_SOURCE_CONFLICT` / `CREDENTIAL_DEPLOYMENT_MISMATCH` (409). Editing frozen settings or deleting a queued event returns `EVENT_SETTINGS_FROZEN` (409). Ordinary API errors use an `error` object with a request ID. Purchase lifecycle responses have a top-level state and, where applicable, a code.

## Student purchase sequence

1. Sign in and read `GET /api/v1/students/credential`. Require `state: "confirmed"` and compare `deployment` to the network, genesis hash and address from the event registration endpoint. Existing B4 credential databases remain pinned to B4. Use an isolated B5.1 issuer and application database for this demonstration.
2. Check the student tier's purchase readiness and get the buyer's 28-byte Cardano payment verification key hash from the wallet.
3. Run the [separate student CLI](student-eligibility.md#student-client-and-http-api) with `claim-managed <private-file> <contract-address> <event-uuid> <tier-uuid> <buyer-hash>` and the dedicated loopback student prover. Export the three public `PORTKEY_RELAY_SOURCE_*` values from the event registration and set `PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT` to the confirmed credential status value. The CLI checks those values against the node before proving. The student secret and membership path stay outside Express. The demonstration uses the CLI for proving.
4. Wait for finalized state. POST the permit ID and exact raw Cardano address to `/challenge`. A `202 PERMIT_NOT_FINALIZED` response has no challenge. Poll with backoff and respect `Retry-After`. The five-minute wallet challenge begins when issued. Purchase authorization expiry starts only when an authorization is saved.
5. Present the purchase for consent in the wallet using `walletApi.signData(addressHex, payloadHex)` from the challenge response. Submit the original permit ID, challenge ID, and returned `signature` and `key` from the same authenticated session. The server rechecks the finalized permit, buyer and route.
6. Receive the signed relay authorization. After a timeout or ambiguous response, GET by permit ID. A recovered envelope has the original expiry. If GET returns `AUTHORIZATION_NOT_ISSUED`, retry submission with the same valid challenge or request a fresh one if it expired. A consumed challenge returns `WALLET_CHALLENGE_REPLAYED`. Use GET to recover that authorization.
7. Pass the signed envelope to the Cardano builder. Require the bound buyer to sign and receive the ownership output. The Cardano policy must verify destination, event, tier, one-ticket quantity and expiry, and atomically consume the replay identity. A failed mint can retry before expiry with the same authorization. An expired authorization is terminal for this release. Do not start a new Midnight claim to work around expiry.

### CLI-assisted checkout

Use the persistent B5.1 application instance, its configured Midnight deployment and its existing SQLite database. The B4 database and temporary regression deployments are separate. Run these commands from the repository root on the student's machine. Use the existing dedicated loopback student proof server and the local demo fee wallet configuration.

```bash
umask 077
student_dir="$(mktemp -d)"
npm --prefix apps/backend --silent run student:client -- generate "$student_dir/student.secret"
```

Keep `student.secret` as a private 32-byte file with mode `0600` outside the checkout. Paste only the command's public `commitment` into **Verify university status**, complete the actual email OTP, and wait for **University pass confirmed**. Connect the funded Preprod wallet and open a purchase-ready student tier. Checkout shows the event ID, tier ID, buyer payment key hash and the confirmed deployment.

```bash
# Fill these values from the real checkout and confirmed credential.
export PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT='<network>:<genesis-hash>:<contract-address>'
IFS=: read -r PORTKEY_RELAY_SOURCE_NETWORK PORTKEY_RELAY_SOURCE_GENESIS_HASH PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS \
  <<< "$PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT"
export PORTKEY_RELAY_SOURCE_NETWORK PORTKEY_RELAY_SOURCE_GENESIS_HASH PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS
export PORTKEY_STUDENT_PROOF_SERVER_URL=http://127.0.0.1:16300
curl -fsS --max-time 5 "$PORTKEY_STUDENT_PROOF_SERVER_URL/version"
event_id='<event UUID>'
tier_id='<student tier UUID>'
buyer_key_hash='<connected wallet payment key hash>'
npm --prefix apps/backend --silent run student:client -- claim-managed "$student_dir/student.secret" \
  "$PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS" "$event_id" "$tier_id" "$buyer_key_hash"
```

Set `PORTKEY_MIDNIGHT_NODE_PORT` and `PORTKEY_MIDNIGHT_INDEXER_PORT` if this application uses ports other than `19944` and `18088`. Supply `PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED` for the configured local Midnight development fee wallet in the CLI environment only. The CLI checks the specified source against the node before using the private file and dedicated prover. Paste the public `permitId` into checkout. If finalization takes longer than the checkout wait, retry with the same ID. The browser waits for the finalized permit, requests CIP-30 consent using the server's exact address and payload bytes, verifies the relay authorization, and prepares the Cardano mint. [CIP-30](https://cips.cardano.org/cip/CIP-0030)

## Limits and trust boundaries

| Endpoint | Per account per minute | Per connected IP per minute |
| --- | ---: | ---: |
| Issue challenge | 15 | 120 |
| Submit proof | 20 | 120 |
| Recover authorization | 30 | 180 |

The quotas persist in SQLite and use fixed one-minute windows. IP scope uses the connected peer. Reverse proxies share their connection quota. A challenge allows five well-formed requests with failing wallet proofs. Cleanup removes expired challenges at issuance and removes the session's challenge rows on logout. The challenge table is capped at 10,000 rows.

SQLite commits proof consumption with authorization persistence. Chain reads complete before the transaction begins. A failing signature, chain outage or failed write leaves the permit's authorization expiry unchanged. A new valid challenge for an already authorized permit returns the original envelope before expiry.

The challenge table links the session hash to public purchase bindings temporarily. The authorization table has no session identifier or institutional email. The backend can correlate requests while handling them and while their challenge rows remain. Request logs contain request ID, method, status and duration. Any authenticated caller with the public permit ID can recover a previously issued buyer-bound authorization for a listed, ready tier. GET only reads existing authorization state.

The managed `relay -- authorize` command can issue and start expiry without browser wallet proof. Access requires the operator's configured key, database and route. Treat shell and signing-key access as privileged. The HTTP API requires wallet proof for issuance. Both paths share the persistent database and pins, and an operator-issued authorization retains its original expiry.

The Cardano testnet address tag applies to multiple testnets. Wallet consent signs the configured destination genesis and policy explicitly. The relay trusts the configured Midnight node and indexer, and the Cardano validator trusts its configured relay key. An authorized purchase becomes a ticket after a Cardano mint confirms. This milestone tested the local Midnight path with a synthetic wallet and destination. Live Lace and Eternl interoperability and Cardano minting remain unverified.

## Configuration and Cardano teammate inputs

Express uses `DATABASE_PATH` for registration and authorization. Migration 005 adds registration tables and migration 006 adds wallet challenges. Express and both operator commands load the same `apps/backend/.env` by default. They share `DATABASE_PATH` and the same source, Cardano route and relay key configuration. The managed relay rejects a separate `PORTKEY_RELAY_DB_PATH`. Use a separate database and port for a demo with B5.1 student issuance. Keep the original B4, database and SMTP configuration for the current instance.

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

## December 12, 2026 wallet challenge integration

The isolated local Ledger 9 test used the running node, indexer, and operator and student proof servers. A fresh B5.1 contract was deployed at block 12884 and its credential was registered at block 12888. Event and tier registration finalized at block 12905. The student process claimed the permit at block 12915 in transaction `008d438a0351500e1f7393da1db199649f9018b7e2bcfc37aa24e4c0e4cd657cb3`.

HTTP issued a challenge without an authorization row, verified the synthetic wallet signature and persisted one authorization. A repeated proof returned `409 WALLET_CHALLENGE_REPLAYED`. Web Crypto verified the relay signature over the existing 258-byte message. The managed operator CLI and GET after restarting Express returned the same envelope from the isolated SQLite database.
