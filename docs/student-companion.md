# Student companion and automated permit proving

Portkey automates student credential generation in the browser (`web/src/lib/student-identity.ts`) and delegates zero-knowledge Midnight purchase permit proving (`claimPurchasePermit`) to a paired loopback **Local Student Companion** running on the student's own device (`127.0.0.1:16301`).

## Why a paired local companion is used

- **Zero secret leakage to the platform backend:** Your 32-byte student credential secret and depth-10 Merkle membership witness are sent only to `127.0.0.1:16301` and your dedicated loopback proof server (`127.0.0.1:16300`), never to `apps/backend`.
- **Midnight SDK requirements:** Installed Midnight Ledger 9 tooling (`@midnightntwrk/midnight-js@6.0.0`, `NodeZkConfigProvider`, and `MidnightWalletProvider`) loads compiled ZKIR/prover assets from `contracts/midnight/managed/portkey` and pays Midnight tDUST fees using a local Midnight wallet seed that must never be exposed to the browser.
- **Origin and token hardening:** The companion binds strictly to `127.0.0.1`, verifies `Host` and `Origin` allowlists, sets Private Network Access headers (`Access-Control-Allow-Private-Network: true`), and requires a constant-time pairing token (`X-Portkey-Companion-Token`) for `/v1/permits/locate` and `/v1/permits/claim`.

## Student-side local setup

1. **Install dependencies and compile Compact credential artifacts (once):**

```bash
npm --prefix contracts/midnight ci
npm --prefix contracts/midnight run compile:credentials
npm --prefix apps/backend ci
```

2. **Start the dedicated student proof server (`9.0.2`) on loopback port `16300`:**

```bash
docker run -d --name portkey-student-proof-server -p 127.0.0.1:16300:6300 midnightntwrk/proof-server:9.0.2
curl -fsS --max-time 5 http://127.0.0.1:16300/version
```

3. **Start the local Midnight node and indexer (if not already running in WSL/Docker):**

```bash
export PORTKEY_MIDNIGHT_INDEXER_SECRET="$(openssl rand -hex 32)"
docker compose -f contracts/midnight/compose.yml up -d --no-recreate --wait --wait-timeout 180
```

4. **Start the paired Local Student Companion on `127.0.0.1:16301`:**

Provide your funded Midnight devnet/local fee wallet seed (`PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED` — use the official `ALICE_LOCAL_SEED` fixture on the local devnet) without committing it to Git:

```bash
export PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED="<your-64-hex-midnight-seed>"
export PORTKEY_STUDENT_PROOF_SERVER_URL=http://127.0.0.1:16300
npm --prefix apps/backend run student:companion
```

5. **Pair once in Portkey Checkout:**

- Open **Verify university status** in the browser and enter only your university email and 6-digit OTP. Your 32-byte student key is generated locally and saved per account. Export an encrypted `.json` backup (or a 32-byte CLI-compatible `.secret` file).
- When checking out a student-only ticket for the first time, paste the pairing token printed by `student:companion` into the **Connect local student prover** prompt.
- Subsequent checkouts reuse the pairing automatically, generate the Midnight zero-knowledge proof, await finality, obtain relay authorization via CIP-30 wallet proof, and mint the Cardano Preprod CIP-68 ticket.

## Recovery and existing CLI credentials

- **Existing CLI `.secret` files:** Open **Verify university status -> Restore an existing student backup or CLI .secret file** to import a previously generated 32-byte `.secret` file or encrypted JSON backup.
- **Interrupted checkouts and page refreshes:** Deterministically derived `permitId` values and pending Cardano `txHash` state are saved locally per account/event/wallet so refreshing or retrying recovers finalized permits and pending transactions instead of submitting duplicate claims.
