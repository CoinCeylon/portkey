# Portkey Cardano Preprod Runbook

Portkey uses **Cardano Preprod (`networkId = 0`)** with a unified Plutus V3 CIP-68 validator (`contracts/cardano/validators/portkey_ticket.ak`) paired with the Midnight eligibility/permit backend in `apps/backend/` and CIP-30 wallets (`Lace`, `Eternl`, `1AM`) in `web/`.

## Architecture Summary

- **Parameterized Plutus V3 Validator (`portkey_ticket.ak`)**:
  - Parameters: `(platform_relayer_pkh: VerificationKeyHash, destination_genesis_hash: ByteArray)`.
  - Compiling once yields a stable `policyId == own_script_hash` and `addr_test1...` script address (`packages/sdk/cardano/blueprint.ts`).
  - **CIP-68 Tokens**:
    - Registry Beacon: `"reg1" + take(blake2b_256(event_id), 28)` carrying `EventRegistry` (Constructor 1).
    - Reference NFT `(100)`: `000643b0 + suffix` carrying `TicketRef` (Constructor 0: CIP-68 metadata, version `1`, `TicketState` extra).
    - User NFT `(222)`: `000de140 + suffix` held in attendee's wallet (or locked in escrow alongside `(100)` while `Listed`).
  - **Invariants Enforced On-Chain**:
    - Exact 258-byte `SignedPurchaseAuthorizationV1` reconstruction and `verify_ed25519_signature` + `interval.is_entirely_before(validity_range, expires_at_unix_ms)` + `consumed_permits` replay list on `student_only` mints.
    - Non-interactive resale escrow (`List` requires holding both `(100)` + `(222)`, enforces `ask_price * 10000 <= face_value * max_resale_bps`).
    - Royalty enforcement on `BuyResale` with a `1_000_000` lovelace (1 tADA) protocol floor when `royalty_bps > 0`.
    - `BuyResale` on `student_only` tickets requires the platform relayer's co-signature. The API currently returns `STUDENT_RESALE_DISABLED` while transaction inspection is hardened.
    - Single-script-input anti-double-satisfaction guard on every `spend`.
    - `Redeem` permanently flips `Active -> Redeemed` via `organizer_pkh` or `platform_relayer_pkh`.

## 1. Configure Cardano Preprod Environment

Follow [the funded demonstration runbook](funded-demo.md#bind-the-funded-cardano-route) for both recovery and fresh setup. Set `DEMETER_API_KEY` (to use `https://${DEMETER_API_KEY}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`) or `BLOCKFROST_PROJECT_ID` (`preprod...`) in your local `.env` / isolated env files. Use the existing wallet for the UniHack instance. The new-wallet command is only for an approved isolated instance with no previous wallet, database or route. It writes the mnemonic and payment key hash to `.env.cardano` and the policy ID and script address to `.env.route`. Verify the [Shelley genesis hash](https://book.world.dev.cardano.org/environments/preprod/config.json), relayer, network magic, funding and separate collateral before registration.

### Reconcile a previous destination route

1. Pause on-chain operations for the affected event. Keep its database, authorizations, credential configuration and registry receipts.
2. Compare the event's `purchase_relay_events` destination genesis, policy and verification key with the approved values. Compare the `event_cardano_registries` policy, script address and transaction ID with the actual Preprod registry. Include outstanding authorizations and ticket and redemption records in the reconciliation.
3. If the event was pinned using the earlier Byron genesis value, its previous policy and script address belong to a different route. Use the recorded transaction IDs and both policy IDs to account for existing mints and uncertain submissions before deciding how to handle affected tickets. Obtain agreement from the event owner and Cardano teammate on the disposition of old tickets and permits. For an approved fresh sale, use a new event UUID and register and pin it through the normal flow. Keep the earlier event and records for audit.

Existing route conflicts block registry operations and relay authorization. Updates to environment variables do not rewrite those records.

## 2. Verification commands

From the repository root with dependencies already installed, run these local checks. The backend test glob excludes devnet integration commands.

```bash
npm --prefix apps/backend run typecheck
npm --prefix apps/backend test
(cd web && ./node_modules/.bin/tsc --noEmit --incremental false && ./node_modules/.bin/eslint src test)
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test --experimental-test-isolation=none web/test/*.test.ts
```

When the Aiken toolchain and dependencies are available, run `(cd contracts/cardano && aiken check)` separately.

## 3. Start the backend and frontend

Use [Verify and start](funded-demo.md#verify-and-start) to load the same six isolated files for the HTTP service and operator CLI. Keep the browser process free of backend secrets.

## 4. End-to-End Demo Verification Flow

1. **Host Registers Event (`/host` -> `/host/new` -> `/host/events/[id]`)**:
   - Connect the organizer payout wallet on Preprod, click **Register on-chain** once, and approve the wallet message. The worker pins the route and finalizes student events and their tiers on Midnight before registering on Cardano. General-only events skip Midnight. Wait for the canonical registry confirmation before selling tickets.
2. **Verify University Email (`VerifyDrawer`)**:
   - Open **Verify university status**, complete the email challenge and wait for confirmation. Save an encrypted backup of the pass created in this browser.
3. **Mint Student Ticket (`/events/[id]`)**:
   - Connect `Lace`, `Eternl`, or `1AM` on **Preprod** (`networkId = 0`; ensure 5 tADA collateral is set).
   - Select the registered student tier and continue checkout. Approve the [local student pass check](student-companion.md) if prompted. After the permit finalizes, review the wallet challenge and sign the Cardano mint.
   - A second student permit for the same credential and event is blocked across tiers.
4. **Capped Resale (`/passes` -> `Resell` -> `/events/[id]` Resale tab)**:
   - Slider enforces `max_resale_bps` cap (e.g., 105%). List on Preprod -> `(100)+(222)` lock into escrow.
   - General-ticket resale uses the on-chain listing price and royalty rules. Student resale is temporarily unavailable.
5. **Gate check-in** uses the wallet-authorized QR in Passes and the authenticated camera or QR text input in Scan. The Preprod worker is disabled by default and can be enabled for a funded, approved backend test with `CARDANO_REDEMPTION_ENABLED=true`. The retired `POST /api/v1/gate/scan` returns `410 GATE_LEGACY_DISABLED`. With verified Cardano configuration, the secure gate APIs read current CIP-68 ownership for wallet-authorized sessions, signed QR validation and pending reservations. Unresolved legacy rows still block the affected assets. [Gate check-in API](gate-checkins.md) · [Cardano redemption handoff](gate-redemption.md)

## Purchase confirmation and recovery

Checkout requires a live Cardano Preprod wallet and builds one ticket per transaction. For mints it requires a confirmed registry UTxO. For resale it re-reads the exact listing and uses its lovelace price. The configured chain provider is checked for Preprod network magic 1. CIP-30 distinguishes testnet from mainnet. Choose **Preprod** in wallets that offer several testnets, and wait for the collateral transaction to confirm on Preprod before signing the purchase. [Cardano environments](https://book.world.dev.cardano.org/environments.html) · [CIP-30](https://cips.cardano.org/cip/CIP-0030)

The MVP confirmation policy requires three canonical blocks including the transaction's block. The backend checks the requested transaction ID, script execution result, canonical block at inclusion height and depth at the reported tip. A script failure at that depth is a failed purchase. Missing or shallow observations remain pending, and provider failures leave confirmation unavailable. The host sees separate submitted and confirmed registry states. This small Preprod depth is a demonstration policy. Deeper rollback and operational handling remain outside this checkout milestone. [Blockfrost API](https://docs.blockfrost.io/)

The browser records the signed transaction ID and its wallet, asset and purchase context before attempting broadcast. A lost acknowledgement or confirmation timeout preserves that record. Use **Check confirmation** in checkout or **Passes** on the same browser and wallet. Only the original transaction is queried. Recovery blocks a new transaction for the same purchase while its outcome is uncertain. The record contains public identifiers and relies on browser storage, so clearing storage or changing browsers loses this recovery trail. Passes refreshes ticket ownership from Cardano after confirmation. Preview events remain visible with purchasing disabled.

### Registry operation and recovery

Student registries require a confirmed Midnight event and exact tier flags, the same configured student issuer deployment and matching relay key and destination pin. A general-only registry encodes zero placeholders in the three unused student fields. Any student-enabled tier takes the strict path. The current Cardano beacon must exist exactly once, at the configured script address, and its immutable datum must match the organizer and frozen event settings. Sold counts and consumed permits can advance.

The service reserves the event in SQLite, which freezes its settings. It signs the registry transaction locally, then stores its hash and exact signed bytes before creating the submission marker. Protect the database and its backups. Registry creation and redemption share the in-process relayer queue. SQLite serializes unresolved relayer transactions across connections and restarts. Resolve an uncertain registry before attempting another relayer transaction.

Upgrading leaves earlier attempts in place. For an older pending registration without a job, choose **Resume registration** and sign with the original organizer wallet. The worker checks the existing attempt and reuses any prepared transaction. It only observes a transaction that might already have been submitted.

Check the registry status endpoint before trying again. The registration worker resumes prepared transactions after lease expiry. An authenticated owner can wake reconciliation using **Check registration now**. The service checks the current beacon again before sending those bytes. If the submission outcome is uncertain, use the recorded transaction ID and authoritative chain evidence to reconcile. The API stays uncertain when evidence is unavailable and never creates an independent replacement. Escalate persistent uncertainty or a conflicting beacon to the operator while retaining the attempt and all previous records.
