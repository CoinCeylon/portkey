# Portkey

Portkey is a UniHack 2026 project for university and event ticketing. It uses Midnight for private student eligibility and per-event purchase limits, and Cardano Preprod for CIP-68 tickets, capped resale, royalties, and redemption. The browser connects a CIP-30 wallet for purchase consent, transaction signing, and wallet-authorized gate QR sessions.

## Architecture

| Component | Responsibility |
| --- | --- |
| `web/` | Next.js catalog, event management, CLI-assisted student checkout, wallet passes, and the attendee and scanner gate interfaces |
| `apps/backend/` | Email OTP, event and staff management, credential issuance, the purchase authorization relay, and the durable gate lifecycle in one Node.js service backed by SQLite |
| `contracts/midnight/` | Ledger 9 Compact contracts for credential commitments, event eligibility, event-scoped nullifiers, and single-ticket B5.1 purchase permits |
| `contracts/cardano/` | The Aiken validator for the event registry, CIP-68 minting and ownership, resale limits and royalties, and TicketRef redemption |
| `packages/sdk/`, `packages/shared-types/`, `tests/` | Shared encodings, API types, and cross-component fixtures |

One B5.1 deployment supplies student issuance, event registration, private permit claims, and finalized relay reads. The relay consumes no new nullifier and signs the existing 258-byte Ed25519 authorization bound to the event, tier, buyer, destination policy and expiry. Cardano checks the authorization against the frozen registry and records the used permit when it mints the ticket pair. A listing, pending purchase, and confirmed Cardano mint are separate states. [Purchase API](docs/purchase-api.md) · [Permit wire format](docs/purchase-permits.md)

## Setup for an existing demonstration environment

Use Node.js 22.23.5 and npm 10.9.9 with the dependencies already installed in `apps/backend/`, `contracts/midnight/`, and `web/`. Use the existing Compact artifacts in `contracts/midnight/managed/portkey/`, the Ledger 9 local network `undeployed1`, and distinct trusted loopback issuer and student proof servers running 9.0.2. For clean-machine installation and compiler setup, see the package runbooks. The normal smoke and devnet integration scripts can deploy or submit transactions and are outside a read-only readiness audit. [Midnight setup](docs/midnight-credentials.md) · [Local integration](docs/midnight-local-integration.md) · [Compatibility matrix](https://docs.midnight.network/relnotes/support-matrix)

Use an owner-only `apps/backend/.env` populated from the approved environment. The backend and managed operator commands run in `apps/backend` when launched with `npm --prefix apps/backend`; relative SQLite and relay key paths resolve from that directory. Point them at the same persistent demo database and retain any existing credential and route pins. Normal backend startup applies additive migrations. Back up an existing database and resolve deployment conflicts before using it for a funded run. [Backend environment example](apps/backend/.env.example) · [Backend setup](apps/backend/README.md)

| Group | Required settings and checks |
| --- | --- |
| HTTP, SQLite, and mail | `AUTH_KEY_HEX`, `FRONTEND_ORIGIN`, `DATABASE_PATH`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`. Match the exact browser origin. Keep the existing SMTP and authentication keys for an existing instance. |
| Student issuance | `STUDENT_EMAIL_DOMAINS`, `STUDENT_EMAIL_HMAC_KEY_HEX`, `PORTKEY_MIDNIGHT_CONTRACT_ADDRESS`, `PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX`, `PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED`. The email HMAC key must be independent of the auth key and match any existing credential pin. |
| Midnight source and operator | `PORTKEY_RELAY_SOURCE_NETWORK=undeployed1`, `PORTKEY_RELAY_SOURCE_GENESIS_HASH`, `PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS`, and operator-only `PORTKEY_EVENT_ISSUER_SECRET_HEX`. The source contract must match the issuer contract. Defaults are node `19944`, indexer `18088`, and issuer prover `http://127.0.0.1:6300`. Override only to match the existing services. |
| Cardano Preprod | `BLOCKFROST_PROJECT_ID`, `CARDANO_RELAYER_MNEMONIC`, `CARDANO_RELAYER_PKH`, `CARDANO_SCRIPT_ADDRESS`, `PORTKEY_RELAY_DESTINATION_GENESIS_HASH`, and `PORTKEY_RELAY_DESTINATION_POLICY_ID`. Use the existing funded relayer, the derived route, network magic `1`, and the canonical Shelley hash `162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86`. |
| Relay and worker | `PORTKEY_RELAY_SIGNING_KEY_FILE` points to an owner-only Ed25519 PKCS#8 key. `PORTKEY_PURCHASE_VERIFICATION_KEY` is its lowercase raw public key. Keep `CARDANO_REDEMPTION_ENABLED=false` for ordinary startup. The funded gate test below requires explicit operator approval. |

Use the official Preprod hosted Blockfrost project. Leave the optional `BLOCKFROST_URL` unset or use `https://cardano-preprod.blockfrost.io/api/v0`. The canonical Shelley hash is an input to script derivation. A route derived with another hash has a different policy and script address and requires reconciliation before use. [Official Cardano Preprod configuration](https://book.world.dev.cardano.org/environments/preprod/config.json) · [Route reconciliation](docs/cardano-preprod.md)

Run the read-only probes first. The genesis response is public chain data. Verify it against the approved source in private configuration.

```bash
curl -fsS --max-time 5 http://127.0.0.1:19944 \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"chain_getBlockHash","params":[0]}'
curl -fsS --max-time 5 http://127.0.0.1:18088/api/v4/graphql \
  -H 'Content-Type: application/json' -d '{"query":"{ block { height hash } }"}'
curl -fsS --max-time 5 http://127.0.0.1:6300/version
curl -fsS --max-time 5 http://127.0.0.1:16300/version
npm --prefix apps/backend run relay -- public-key
```

For the approved setup, start the two applications in separate terminals from the repository root.

```bash
npm --prefix apps/backend run start
```

```bash
BACKEND_URL=http://127.0.0.1:4000 npm --prefix web run dev -- --hostname localhost --port 3000
```

```bash
curl -fsS http://127.0.0.1:4000/api/v1/health
curl -fsS http://127.0.0.1:4000/api/v1/ready
curl -fsS http://localhost:3000/api/v1/health
curl -fsS http://127.0.0.1:4000/api/v1/cardano/config
```

`/health` checks HTTP liveness and `/ready` checks SQLite access. Cardano configuration, a confirmed registry, a confirmed student credential, and tier purchase readiness are separate gates. The frontend proxy must reach the same backend instance. [Cardano runbook](docs/cardano-preprod.md) · [Purchase readiness](docs/purchase-api.md)

## One funded student ticket and redemption

The following procedure submits transactions when executed. Use tester accounts and an approved Preprod event with an admission window that will still be open for the gate test.

1. **Register the event.** Sign in as its organiser, set one student tier, and select **Register on-chain** in **Manage Event** to queue Midnight registration. Run the operator command below with the event UUID. Verify finalized registration and the pinned source, destination and relay key. In **Manage Event**, connect the genuine Preprod organiser wallet and select **Register on-chain** again to submit the Cardano registry. Wait for the exact registry beacon to be confirmed, then make the event listed if it is still a draft. The platform relayer needs separate pure-ADA fee and collateral inputs. Use at least 5 tADA in its dedicated collateral output for the demonstration. [Registry setup and recovery](docs/cardano-preprod.md#registry-operation-and-recovery)

   ```bash
   event_id='<event UUID from Manage Event>'
   npm --prefix apps/backend run event:register -- "$event_id"
   curl -fsS "http://127.0.0.1:4000/api/v1/cardano/events/$event_id/registry"
   ```

2. **Enroll the attendee.** Use their existing private student file if already enrolled on this deployment. For a new, approved attendee, create a private file outside the checkout and paste only its public commitment into **Verify university status**. Complete the real institutional email OTP and wait for **University pass confirmed**. Confirm that the reported deployment matches the registration source exactly. [Credential setup](docs/student-eligibility.md)

   ```bash
   umask 077
   student_dir="$(mktemp -d)"
   student_file="$student_dir/student.secret"
   node apps/backend/scripts/credential-client.ts generate "$student_file"
   ```

3. **Claim one permit.** Connect the actual attendee wallet on Cardano Preprod and open checkout for the registered student tier. Before claiming, ensure the wallet has confirmed 5 tADA collateral and a separate funding input with the tier price, locked CIP-68 output value and fees. For a 5 tADA tier, one separate 25 tADA funding input gives the demo room for fees. Use the public event ID, tier ID, buyer payment key hash and confirmed credential deployment shown in checkout. Run the following from the repository root in a separate student shell. The student command receives its own loopback prover, the private student file and the configured local devnet fee-wallet seed. It does not need the backend’s SMTP, relayer or issuer credentials. [CLI-assisted checkout](docs/purchase-api.md#cli-assisted-checkout)

   ```bash
   export PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT='<network>:<source genesis hash>:<B5.1 contract address>'
   IFS=: read -r PORTKEY_RELAY_SOURCE_NETWORK PORTKEY_RELAY_SOURCE_GENESIS_HASH PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS \
     <<< "$PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT"
   export PORTKEY_RELAY_SOURCE_NETWORK PORTKEY_RELAY_SOURCE_GENESIS_HASH PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS
   export PORTKEY_STUDENT_PROOF_SERVER_URL=http://127.0.0.1:16300
   event_id='<checkout event UUID>'
   tier_id='<checkout student tier UUID>'
   buyer_key_hash='<checkout wallet payment key hash>'
   student_file='<path to the attendee private file>'
   (
     IFS= read -rs -p 'Existing local Midnight fee-wallet seed: ' PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
     printf '\n'
     export PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
     node apps/backend/scripts/credential-client.ts claim-managed "$student_file" \
       "$PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS" "$event_id" "$tier_id" "$buyer_key_hash"
   )
   ```

   Set the public node and indexer port overrides in that shell if the local services use other ports. An ambiguous Midnight submission can be checked with the same command and arguments using `locate` in place of `claim-managed`. Wait for the original attempt to settle and recover the same permit ID.

4. **Mint and confirm.** Paste the public `permitId` into checkout. Approve the exact CIP-30 challenge in the same wallet, then sign the one-ticket Cardano mint. HTTP issues the authorization after verifying the finalized permit and the buyer’s proof. The optional operator `relay -- authorize` command uses the same database and starts expiry without that wallet prompt, so leave it out of the browser demo. Keep the original transaction ID if broadcast is uncertain. Wait for successful execution and three canonical blocks, then verify both CIP-68 assets and refresh **Passes**. An expired authorization is terminal. [Purchase confirmation and recovery](docs/cardano-preprod.md#purchase-confirmation-and-recovery)

   ```bash
   mint_tx_id='<exact Cardano mint transaction ID shown in checkout>'
   curl -fsS "http://127.0.0.1:4000/api/v1/cardano/tx/$mint_tx_id"
   ```

5. **Reserve and redeem at the gate.** Assign a real staff account to the event and its gate. In **Passes**, activate the QR with the same attendee wallet. In **Scan**, sign in as assigned staff, select the registered event, and scan or paste the exact QR while it is valid. Record the check-in ID and observe the initial `202 pending_redemption`. During an approved funded run, the operator can start the same demo backend with the existing database and `CARDANO_REDEMPTION_ENABLED=true npm --prefix apps/backend run start` after stopping any backend occupying that port. Keep the worker off outside the approved run. Monitor the check-in from **Scan**, including after reload, until it reports the original redemption transaction and three canonical blocks. The authenticated status endpoint is `GET /api/v1/events/{eventId}/check-ins/{checkInId}`. Compare the reported transaction with the actual chain effects. It must consume the TicketRef, read the attendee's current user NFT output as a reference input, preserve the user NFT, and return the reference NFT to the script with the `Redeemed` datum. Repeat a scan to verify duplicate protection without authorizing physical entry a second time. [Gate check-in API](docs/gate-checkins.md) · [Funded redemption procedure](docs/gate-redemption.md#funded-preprod-verification)

## Security and verification status

- Student secrets and membership paths stay with the student client and its trusted local prover. The backend issues credentials against a separately configured issuer commitment. The relay and its signing key are trusted components, and the API can correlate wallet and purchase activity during authorization. [Credential privacy](docs/midnight-credentials.md) · [Relay trust boundaries](docs/purchase-api.md#limits-and-trust-boundaries)
- Wallet gate activation keeps the temporary private key non-exportable in browser memory and signs a QR for each 30-second slot. A copy can be presented during its valid slot. Atomic reservation prevents a second reservation for the same ticket. A pending reservation and a confirmed redemption are distinct from the staff decision to grant physical entry. Student resale co-signing and the legacy scanner are disabled. [Gate sessions](docs/gate-sessions.md) · [Rotating QR format](docs/gate-qr.md)
- The redemption adapter persists the exact signed transaction before broadcast. Its CIP-31 reference input protects the backend-generated transaction if the user NFT moves first. The deployed validator permits independently constructed organizer or relayer redemptions without requiring that reference input. Blockfrost is trusted for canonical evidence, and a rollback beyond the confirmation threshold requires operator handling. [CIP-31](https://cips.cardano.org/cip/CIP-0031) · [Durable redemption](docs/gate-redemption.md)
- The 13 December 2026 local readiness audit confirmed the `undeployed1` node, a finalized indexer view matching the node, both 9.0.2 proof-server version endpoints, and finalized reads of documented historical B5.1 contracts. The audited application environment had no selected B5.1 source or issuer, no relay key configuration, and an incomplete Cardano route. Its SQLite file was at migration 003. The backend and frontend proxy refused loopback connections during the check. The audit used read-only database and network probes.
- Historical local Ledger 9 tests exercised proof generation, contract execution and relay signing. Offline regressions also build a two-tier Cardano registry and serialize both CIP-68 mint assets with the student permit. The builders fund the inline datum minimum while preserving the validator’s floor. The funded Preprod purchase and redemption across the wallet, API, scanner and live ledger remain to be verified. [Historical Midnight results](docs/purchase-api.md#december-12-2026-wallet-challenge-integration) · [Funded verification checklist](docs/gate-redemption.md#funded-preprod-verification)
