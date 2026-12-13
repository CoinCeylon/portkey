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

For an existing funded relayer, use [the demonstration procedure](funded-demo.md#bind-the-funded-cardano-route) to verify the supplied wallet and derive its route. Skip wallet generation. The following bootstrap steps apply only to a new, independent Preprod setup.

1. Generate a fresh Preprod relayer mnemonic & derived `policyId`:
   ```bash
   cd apps/backend
   npm run cardano:generate-relayer
   ```
2. Fund the printed `addr_test1...` relayer address with test ADA from the [Cardano Preprod Faucet](https://docs.cardano.org/cardano-testnets/tools/faucet/).
3. Populate `apps/backend/.env` (never commit `.env`):
   ```env
   BLOCKFROST_PROJECT_ID=preprod_your_project_id
   CARDANO_RELAYER_MNEMONIC="your twenty four words..."
   CARDANO_RELAYER_PKH=<56-hex-relayer-pkh>
   CARDANO_SCRIPT_ADDRESS=<derived-script-address>
   PORTKEY_RELAY_DESTINATION_GENESIS_HASH=162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86
   PORTKEY_RELAY_DESTINATION_POLICY_ID=<56-hex-policy-id>
   CARDANO_EXPLORER_BASE_URL=https://preprod.cexplorer.io
   CARDANO_REFERENCE_LKR_PER_ADA=200
   ```
   Use a hosted Blockfrost Preprod key. If `BLOCKFROST_URL` is provided, it must be `https://cardano-preprod.blockfrost.io/api/v0`. The service checks network magic 1 and derives the policy and address from the configured Shelley genesis and actual relayer key. [Official Preprod configuration](https://book.world.dev.cardano.org/environments/preprod/config.json) · [Blockfrost API](https://docs.blockfrost.io/)

### Reconcile a previous destination route

1. Pause on-chain operations for the affected event. Keep its database, authorizations, credential configuration and registry receipts.
2. Compare the event's `purchase_relay_events` destination genesis, policy and verification key with the approved values. Compare the `event_cardano_registries` policy, script address and transaction ID with the actual Preprod registry. Include outstanding authorizations and ticket and redemption records in the reconciliation.
3. If the event was pinned using the earlier Byron genesis value, its previous policy and script address belong to a different route. Use the recorded transaction IDs and both policy IDs to account for existing mints and uncertain submissions before deciding how to handle affected tickets. Obtain agreement from the event owner and Cardano teammate on the disposition of old tickets and permits. For an approved fresh sale, use a new event UUID and register and pin it through the normal flow. Keep the earlier event and records for audit.

Existing route conflicts block registry operations and relay authorization. Updates to environment variables do not rewrite those records.

## 2. Verification Commands

```bash
# 1. Aiken Plutus V3 contract checks & build
cd contracts/cardano && aiken check && aiken build

# 2. Backend TypeScript & test suite
cd apps/backend && npm run typecheck
cd apps/backend && node --test test/cardano.test.ts test/backend.test.ts test/purchases.test.ts test/wallet-challenges.test.ts test/wallet-signature.test.ts test/student-eligibility.test.ts

# 3. Frontend TypeScript, ESLint, & Next.js production build
cd web && npx tsc --noEmit && npm run lint && npm run build
```

## 3. Start Backend + Frontend

```bash
# Terminal 1: Backend API
cd apps/backend && npm start

# Terminal 2: Next.js Web App
cd web && npm run dev
```

## 4. End-to-End Demo Verification Flow

1. **Host Registers Event (`/host` -> `/host/new` -> `/host/events/[id]`)**:
   - For a student-enabled event, queue Midnight registration in Manage Event and use the operator registration command to finalize the exact tiers and pin the relay route. Once finalized, click **Register on-chain** to submit the Cardano registry. General-only events can register directly on Cardano.
2. **Verify University Email (`VerifyDrawer`)**:
   - Generate the private file with the student CLI. Paste the public commitment into Verify University Status, complete the actual email OTP, and wait for credential confirmation.
3. **Mint Student Ticket (`/events/[id]`)**:
   - Connect `Lace`, `Eternl`, or `1AM` on **Preprod** (`networkId = 0`; ensure 5 tADA collateral is set).
   - Select the registered student tier, use the public checkout values with `claim-managed`, then paste the permit ID. Finish wallet consent after the permit finalizes and sign the Cardano mint. [CLI-assisted checkout](purchase-api.md#cli-assisted-checkout)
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

Check the registry status endpoint before trying again. A repeated authenticated registry POST with the same organizer can resume an attempt that was prepared but never started submission. The service checks the current beacon again before sending those bytes. If the submission outcome is uncertain, use the recorded transaction ID and authoritative chain evidence to reconcile. The API stays uncertain when evidence is unavailable and never creates an independent replacement. Escalate persistent uncertainty or a conflicting beacon to the operator while retaining the attempt and all previous records.
