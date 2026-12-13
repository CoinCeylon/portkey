# Funded student ticket demonstration

Use this guide for a controlled purchase on an existing local Midnight Ledger 9 network and Cardano Preprod. A complete run needs evidence for one issued credential, one finalized permit, one confirmed mint and one confirmed redemption. A wallet prompt, a relay signature or a pending check-in alone cannot establish success.

**Resuming UniHack** — Start with the [private directory](#prepare-a-private-directory) and service checks. Skip the entire fresh-instance section. [Verify the existing wallet](#check-an-existing-wallet-offline), [add provider access](#add-provider-access-separately) if missing, then [verify and start](#verify-and-start). Keep the API restricted to trusted demonstration users. An authenticated event owner can request a registry funded by the relayer.

## Choose the instance before provisioning

For recovery, match the original private configuration and SQLite backup against the approved network, genesis, contract, issuer commitment, mailbox HMAC key, relay key, event pins and Cardano registry. Retain the same authentication key. If they match, use the [verification and startup steps](#verify-and-start) with the recovered files. Skip key generation and deployment. A small migration number alone says nothing about deployment compatibility.

If any original authority is missing, preserve the records. A different secret cannot open a deployed issuer commitment. A historical test contract can still contain valid permits after its issuer and database have been discarded. A new relay key is suitable only for a fresh event without a pre-existing route or registry. Consult the Cardano operator about any external registry, pending transaction or earlier route first.

**Obtain operator approval before creating fresh keys or deploying.** Obtain separate approval for funded transactions and worker activation. The commands below target a new private directory for an isolated demonstration. Never repoint an existing database or reuse a regression event. Do not run `student:provision:devnet` for this procedure. It deploys and immediately registers a supplied event and tier outside the managed owner request. The [deployment helper](../contracts/midnight/src/deploy-demo.ts) deploys only the current contract.

## Prepare a private directory

Run the operator commands in Bash from the repository root. Start with the existing protected candidate if it has already been prepared. These commands keep the ordinary backend `.env` out of the process. Do not enable shell tracing. Avoid the default backend npm start and operator shortcuts here because they load the ordinary backend environment.

```bash
set +x
umask 077
D="$PWD/apps/backend/data/unihack-2026"
mkdir -p -m 700 "$D"
stat -c '%a %U %n' "$D" "$D/.env.candidate"
df -h /mnt/c
df -B1 --output=avail /mnt/c
```

For this WSL demonstration keep at least 3,000,000,000 bytes free on C before live proof generation or frontend startup. Aim for 5 GB. Use a local directory owned by the operator with mode `0700`. Each private file must be owned by that user with mode `0600`. The backend ignores its `data/` directory in Git. Keep an encrypted backup outside the working tree. For another installation, create a private `.env.candidate` from the [example](../apps/backend/.env.example) with only these settings.

| Settings | Expected input |
| --- | --- |
| `NODE_ENV`, `HOST`, `PORT`, `FRONTEND_ORIGIN` | Development, `127.0.0.1`, `4000`, `http://localhost:3000` for these commands |
| `AUTH_KEY_HEX`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Existing approved authentication key and working SMTP account with verified sender |
| `DATABASE_PATH` | Absolute path to `portkey.sqlite` inside the private directory. Leave `PORTKEY_RELAY_DB_PATH` unset. |
| `STUDENT_EMAIL_DOMAINS` | For UniHack use exactly `eng.pdn.ac.lk`. Approve other domains separately. |
| `PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED` | Existing fee wallet for this local development network only. Never use it for the relay or any public wallet. |
| `MIDNIGHT_PROOF_SERVER_URL`, `PORTKEY_MIDNIGHT_NODE_PORT`, `PORTKEY_MIDNIGHT_INDEXER_PORT` | `http://127.0.0.1:6300`, `19944`, `18088` |
| `PORTKEY_RELAY_SOURCE_NETWORK`, `PORTKEY_RELAY_SOURCE_GENESIS_HASH` | `undeployed1` and its approved lowercase 32-byte genesis hash without `0x` |
| `PORTKEY_RELAY_DESTINATION_GENESIS_HASH` | [Canonical Preprod Shelley hash](https://book.world.dev.cardano.org/environments/preprod/config.json) `162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86` |
| `CARDANO_REDEMPTION_ENABLED` | `false` |

This is an incomplete input file. The application requires the full student group together. Leave unavailable fields absent. The student secret and `PORTKEY_STUDENT_PROOF_SERVER_URL` belong only in the separate student environment.

### Check the existing services

Expect the approved chain and genesis, an advancing indexer and version `9.0.2` from each loopback proof server. The helper also checks a canonical finalized block. Version checks do not generate a proof. Reuse the installed dependencies and compiled `contracts/midnight/managed/portkey` bindings, proving and verifying keys.

```bash
curl -fsS --max-time 5 http://127.0.0.1:19944 -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"system_chain","params":[]}'
curl -fsS --max-time 5 http://127.0.0.1:19944 -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"chain_getBlockHash","params":[0]}'
curl -fsS --max-time 5 http://127.0.0.1:18088/api/v4/graphql \
  -H 'Content-Type: application/json' -d '{"query":"{ block { height hash } }"}'
curl -fsS --max-time 5 http://127.0.0.1:6300/version
curl -fsS --max-time 5 http://127.0.0.1:16300/version
```

## Fresh instance only

### Create independent keys once

After approval, use this only in a fresh directory. The writes are exclusive. On any failure inspect which files exist and recover them before continuing. Never overwrite a key or create a second authority to work around a mismatch.

```bash
env -i HOME="$HOME" PATH="$PATH" node --env-file="$D/.env.candidate" --input-type=module - "$D" <<'JS'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, lstatSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readRelaySigningKey, relayVerificationKey } from './apps/backend/src/purchase-relay-key.ts'
const dir = process.argv[2]
const stat = lstatSync(dir)
const db = join(dir, 'portkey.sqlite')
const key = join(dir, 'relay.pem')
const file = join(dir, '.env.keys')
if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) ||
    process.env.DATABASE_PATH !== db || process.env.CARDANO_REDEMPTION_ENABLED !== 'false' ||
    [db, db+'-wal', db+'-shm', key, file, join(dir, 'maintenance.key'), join(dir, '.env.deployment')].some(existsSync)) {
  throw Error('Expected a new isolated demo instance')
}
const opts = { mode: 0o600, flag: 'wx', flush: true }
const relay = generateKeyPairSync('ed25519').privateKey
writeFileSync(key, relay.export({ type: 'pkcs8', format: 'pem' }), opts)
const verification = relayVerificationKey(readRelaySigningKey(key))
writeFileSync(file, [
  'PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX=' + randomBytes(32).toString('hex'),
  'STUDENT_EMAIL_HMAC_KEY_HEX=' + randomBytes(32).toString('hex'),
  'PORTKEY_RELAY_SIGNING_KEY_FILE=' + key,
  'PORTKEY_PURCHASE_VERIFICATION_KEY=' + verification, ''
].join('\n'), opts)
JS
env -i HOME="$HOME" PATH="$PATH" node --env-file="$D/.env.keys" apps/backend/scripts/purchase-relay.ts public-key
```

Record the raw public verification key for the operator and Cardano teammate. The relay uses Ed25519 PKCS#8 PEM. Its key, the issuer secret, the email key, the maintenance authority and both chains’ fee wallets serve different purposes.

### Deploy once on the existing Midnight network

Back up the new private files. Serialize use of the shared local fee wallet across the operator, issuance and student CLI. **This command submits a deployment transaction.** Run only after approval.

```bash
env -i HOME="$HOME" PATH="$PATH" node --env-file="$D/.env.candidate" --env-file="$D/.env.keys" \
  contracts/midnight/src/deploy-demo.ts deploy-once
```

The helper saves `maintenance.key` before submission and records the public transaction and matching issuer and relay source addresses in `.env.deployment` after success. Back up both immediately. The maintenance key stays outside the app environment. If the attempt stops after writing the key, treat the outcome as uncertain. Recover the original transaction and address from its receipt or the canonical node and indexer. Reconcile the deployment and maintenance authority with the operator. Never delete the guard or run a second deployment on a timeout.

After finality, verify the address, protocol version 1 and sealed issuer commitment. If needed, retry **only this read** while the indexer catches up.

```bash
env -i HOME="$HOME" PATH="$PATH" node --env-file="$D/.env.candidate" --env-file="$D/.env.keys" \
  --env-file="$D/.env.deployment" contracts/midnight/src/deploy-demo.ts verify
```

## Bind the funded Cardano route

Each operator file has one purpose. The UniHack instance already has its own relayer. **Skip wallet generation, key creation and deployment when resuming it.** Preserve the original `.env.cardano` and `.env.route`. The teammate only needs to provide access to an authorized hosted Blockfrost Preprod project.

| File under `$D` | Contents | Custodian |
| --- | --- | --- |
| `.env.candidate` | Application, SMTP, absolute database path, local fee wallet, approved source and destination genesis, redemption off | Backend operator |
| `.env.keys` | Issuer authority, separate student HMAC key, path to `relay.pem` and raw verification key | Midnight operator |
| `.env.deployment` | Public transaction receipt and matching Midnight contract addresses | Midnight operator |
| `.env.cardano` | Quoted `CARDANO_RELAYER_MNEMONIC` and matching `CARDANO_RELAYER_PKH` | Relayer operator |
| `.env.route` | `PORTKEY_RELAY_DESTINATION_POLICY_ID` and `CARDANO_SCRIPT_ADDRESS` derived from the relayer and the Preprod Shelley hash | Relayer operator |
| `.env.blockfrost` | Only `BLOCKFROST_PROJECT_ID` | Cardano project owner supplies access, local operator saves it |

### New relayer only

A fresh wallet changes the policy and script address. First rule out any previous wallet, registry, route pin, database, pending operation or external sale for the instance. Only after explicit approval, from the repository root with a new private directory and its own `.env.candidate`, run once.

```bash
env -i HOME="$HOME" PATH="$PATH" node apps/backend/scripts/generate-cardano-relayer.ts "$D"
```

The helper uses Mesh to create one 24-word Preprod wallet. It reserves `.env.cardano` exclusively, saves the mnemonic before wallet derivation and writes the public route exclusively. Only the funding address, payment key hash, policy ID and script address go to stdout. No provider key is needed. Back up both files privately. If creation stops partway, preserve the partial files and recover the original wallet with the operator. Do not retry by removing a guard or switching to a different wallet.

### Check an existing wallet offline

For a recovered instance restore both wallet and route files from the same backup. Verify the saved route against the SDK and the actual mnemonic without any provider request. Compare the public results with the agreed funding destination and any earlier registry before continuing.

```bash
env -i HOME="$HOME" PATH="$PATH" node --env-file="$D/.env.candidate" --env-file="$D/.env.cardano" \
  --env-file="$D/.env.route" --input-type=module <<'JS'
import { CARDANO_PREPROD_GENESIS_HASH, loadCardanoConfig, requireMatchingRelayer } from './apps/backend/src/cardano/config.ts'
import { createRelayerWallet } from './apps/backend/src/cardano/relayer.ts'
try {
  const e = process.env
  if (e.PORTKEY_RELAY_DESTINATION_GENESIS_HASH !== CARDANO_PREPROD_GENESIS_HASH) throw Error()
  const cfg = loadCardanoConfig(e)
  const { address, pkh } = await createRelayerWallet(cfg.relayerMnemonicWords)
  requireMatchingRelayer(cfg.relayerPkh, pkh)
  console.log({ address, pkh, policyId: cfg.policyId, scriptAddress: cfg.scriptAddress })
} catch { console.error('Relayer or saved Preprod route mismatch. Stop.'); process.exitCode = 1 }
JS
```

Use the confirmed wallet address for the [Preprod faucet](https://docs.cardano.org/cardano-testnets/tools/faucet/). Save the transaction ID. One faucet output can leave the wallet without separate collateral. Plan a pure 5 tADA collateral UTxO and at least 15 tADA in separate pure fee and funding inputs for this demonstration. If necessary request another funding output or arrange an explicitly approved split. Recheck after registry creation and before redemption.

### Add provider access separately

Leave `.env.blockfrost` absent until the project owner provides the authorized ID through a private channel. Do not set `BLOCKFROST_URL`. The service uses the hosted Preprod endpoint and checks network magic 1. Save the ID once without echoing it or putting it in shell history. The format check alone cannot verify access.

```bash
(
  set +x
  umask 077
  set -o noclobber
  IFS= read -rs -p 'Authorized Blockfrost Preprod project ID: ' project_id || exit 1
  printf '\n'
  [[ "$project_id" =~ ^preprod[A-Za-z0-9]{32}$ ]] || exit 1
  printf 'BLOCKFROST_PROJECT_ID=%s\n' "$project_id" > "$D/.env.blockfrost"
)
```

## Verify and start

Once all six files exist, define the same Bash array in each operator terminal from the repository root. Use this array for the API, managed relay, registration and any separately approved worker run. The offline wallet check and Midnight-only commands above use smaller sets of files. Keep the student and frontend processes separate. The explicit files avoid the ordinary `.env` and stale shell overrides. Make sure no field appears in more than one file.

```bash
set +x
umask 077
D="$PWD/apps/backend/data/unihack-2026"
demo_files=(--env-file="$D/.env.candidate" --env-file="$D/.env.keys" --env-file="$D/.env.deployment"
            --env-file="$D/.env.cardano" --env-file="$D/.env.route" --env-file="$D/.env.blockfrost")
demo_node=(env -i HOME="$HOME" PATH="$PATH" node "${demo_files[@]}")
```

Perform these read-only checks first. Require the intended absolute database path, matching issuer and relay key, a real Preprod provider with magic 1, and distinct collateral and fee inputs. Check the actual amounts against the intended fees, outputs and minimum ADA. A successful format check cannot prove funding.

```bash
"${demo_node[@]}" contracts/midnight/src/deploy-demo.ts verify
"${demo_node[@]}" apps/backend/scripts/purchase-relay.ts public-key
"${demo_node[@]}" --input-type=module - "$D" <<'JS'
import { lstatSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { loadConfig } from './apps/backend/src/config.ts'
import { loadPurchaseApiConfig, managedPurchaseDatabasePath, requireManagedRelayRoute } from './apps/backend/src/purchase-relay-config.ts'
import { readConfiguredRelaySigningKey } from './apps/backend/src/purchase-relay-key.ts'
import { prepareCardanoService } from './apps/backend/src/cardano/routes.ts'
import { isPureLovelaceUtxo, lovelaceOfUtxo, selectRelayerCollateral } from './apps/backend/src/cardano/relayer.ts'
try {
  const e = process.env
  const dir = process.argv[2]
  const folder = lstatSync(dir)
  if (!folder.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o777) !== 0o700) throw Error()
  const seen = new Set()
  for (const suffix of ['candidate', 'keys', 'deployment', 'cardano', 'route', 'blockfrost']) {
    const file = dir + '/.env.' + suffix
    const st = lstatSync(file)
    if (!st.isFile() || st.uid !== folder.uid || (st.mode & 0o777) !== 0o600) throw Error()
    const keys = Object.keys(parseEnv(readFileSync(file, 'utf8')))
    if (suffix === 'blockfrost' && (keys.length !== 1 || keys[0] !== 'BLOCKFROST_PROJECT_ID')) throw Error()
    for (const key of keys) {
      if (seen.has(key)) throw Error()
      seen.add(key)
    }
  }
  const app = loadConfig(e)
  const { source, relay } = loadPurchaseApiConfig(e)
  if (!app.student || !source || !relay || app.student.address !== source.sourceContractAddress ||
      relay.keyFile !== dir + '/relay.pem' || !e.PORTKEY_RELAY_DESTINATION_GENESIS_HASH ||
      app.databasePath !== process.argv[2] + '/portkey.sqlite' ||
      app.databasePath !== managedPurchaseDatabasePath(e) || e.CARDANO_REDEMPTION_ENABLED !== 'false') throw Error()
  requireManagedRelayRoute(e, relay)
  readConfiguredRelaySigningKey(relay.keyFile, relay.verificationKey)
  const service = await prepareCardanoService(e, () => {})
  if (!service.client || !service.relayer) throw Error()
  const utxos = await service.relayer.getUtxos()
  const pure = utxos.filter(u => u.output.address === service.relayer.address && isPureLovelaceUtxo(u))
  const collateral = pure.length ? selectRelayerCollateral(pure) : undefined
  const feeFunds = pure.filter(u => u !== collateral).reduce((sum, u) => sum + lovelaceOfUtxo(u), 0n)
  const balance = utxos.reduce((sum, u) => sum + lovelaceOfUtxo(u), 0n)
  console.log({ address: service.relayer.address, balance, feeFunds,
    pure: pure.map(u => ({ ...u.input, lovelace: lovelaceOfUtxo(u), collateral: u === collateral })) })
  if (!collateral || lovelaceOfUtxo(collateral) < 5000000n || feeFunds < 15000000n) throw Error()
  console.log({ database: app.databasePath, policy: service.config.policyId, script: service.config.scriptAddress,
    relay: relay.verificationKey, pureInputs: pure.length })
} catch { console.error('Preflight failed. Stop and reconcile configuration, provider or funding.'); process.exitCode = 1 }
JS
```

Stop if any check fails. The amounts above are demo funding targets. Confirm the specific faucet transaction separately, including its receiving address and output value. An output that was already spent will no longer appear in the UTxO list.

```bash
IFS= read -r -p 'Faucet transaction ID: ' faucet_tx
"${demo_node[@]}" --input-type=module - "$faucet_tx" <<'JS'
import { prepareCardanoService } from './apps/backend/src/cardano/routes.ts'
try {
  const hash = process.argv[2]
  if (!/^[0-9a-f]{64}$/.test(hash)) throw Error()
  const service = await prepareCardanoService(process.env, () => {})
  const tx = await service.client.fetchTxInfo(hash)
  if (tx.state !== 'confirmed') throw Error()
  const effects = await service.evidence.transactionEffects(hash, AbortSignal.timeout(10000))
  const received = effects.outputs.filter(o => !o.collateral && o.address === service.relayer.address)
    .flatMap(o => o.amount).filter(a => a.unit === 'lovelace').reduce((sum, a) => sum + BigInt(a.quantity), 0n)
  if (effects.hash !== hash || received <= 0n) throw Error()
  console.log({ hash, received, block: tx.blockHash, confirmations: tx.confirmations })
} catch { console.error('Faucet payment unverified. Check provider, transaction, depth and destination.'); process.exitCode = 1 }
JS
```

The first approved backend start creates and migrates the isolated SQLite file, connects to SMTP and pins the student configuration. Ordinary starts leave redemption disabled. Use separate terminals for the API and web app.

```bash
"${demo_node[@]}" apps/backend/src/server.ts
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

Check HTTP liveness, SQLite readiness and proxy reachability. Require `enabled: true`, Preprod and the agreed public route from Cardano config. Check startup logs for optional service failures. Test actual email delivery at login. Use separate browser profiles for organizer, student and staff.

## Run one funded purchase

### 1. Register and list the event

1. Confirm approval for the funded run. The existing Preprod relayer needs a dedicated pure-ADA collateral output of 5 tADA for this test and other pure-ADA inputs for the registry, fees and subsequent redemption. Ensure the buyer has separate confirmed collateral and funding. For a 5 tADA tier, a separate 25 tADA funding input gives room for fees and locked output value. Verify actual wallet estimates.
2. Sign in as organizer and connect the real Preprod organizer wallet. Create a new event with a student tier priced at least 2 tADA. Verify the server saved its UUID and the exact tier ID. Set the event times so purchase can finish before the gate test and redemption can complete while admission is open. Check capacity, price, resale and royalty terms. Invite a separate scanner account and have it accept the correct gate assignment.
3. In **Manage Event**, select **Register on-chain**. For a student tier the first request freezes the event and tiers and queues Midnight registration. Visibility remains editable. Use the saved event UUID in a second operator terminal configured with the same `demo_node` array.

```bash
IFS= read -r -p 'Saved event UUID: ' event_id
"${demo_node[@]}" --input-type=module - "$event_id" <<'JS'
process.env.PORTKEY_EVENT_ISSUER_SECRET_HEX = process.env.PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX
await import('./apps/backend/scripts/register-event.ts')
JS
```

The contract uses the same sealed issuer commitment for credentials, events and tiers. The wrapper sets the event variable only in the operator process. The command checks the owner request, pins the complete source, destination and relay key and reconciles registration against finalized ledger state. Wait for `registered`. For pending results allow time for finality and rerun the same command with the same event ID. Stop on conflict. See the [registration lifecycle](purchase-api.md#registration-lifecycle).

4. Refresh **Manage Event**. Reconnect the same organizer wallet and verify the payout key before registration. The owner session authorizes the relayer to pay for the registry. The server does not require an organizer wallet signature. Select **Register on-chain** again to submit the Cardano registry. Record the transaction ID. Wait for the exact registry beacon and immutable parameters to be confirmed. List the event if it is still a draft.

```bash
curl -fsS "http://127.0.0.1:4000/api/v1/cardano/events/$event_id/registry"
```

Check the signed-in tier’s `GET /api/v1/events/{eventId}/tiers/{tierId}/purchase-readiness` for `purchaseReady: true`. This checks relay eligibility. Separately require a confirmed Cardano registry with the expected organizer, price, student flag and remaining tier supply before consuming a student nullifier. A permit does not reserve inventory. If registration is uncertain, preserve its transaction ID and follow [registry recovery](cardano-preprod.md#registry-operation-and-recovery).

### 2. Enroll the student

Use a separate student shell at the repository root. Do not load backend environment files. Reuse the original private file for an existing credential. For a new attendee, generate it once in a persistent private directory on the student's machine.

```bash
umask 077
student_dir="$HOME/.local/share/portkey-student"
mkdir -p -m 700 "$student_dir"
student_file="$student_dir/unihack-2026.secret"
node apps/backend/scripts/credential-client.ts generate "$student_file"
```

Keep the file private and backed up. Paste only the public commitment into **Verify university status**. Complete the real university email challenge and wait for **University pass confirmed**. Compare the deployment from `GET /api/v1/students/credential` with the event’s registered source. Wait for issuance to finish before the student uses the shared local fee wallet.

### 3. Claim a single permit

Connect the actual buyer’s Preprod wallet and open the student tier in checkout. Use its event UUID, tier UUID and 56-hex payment key hash. Use the exact confirmed credential deployment in `network:genesis:contract` form. The browser does not perform the private proof. Run this in the student shell with its own trusted loopback prover.

```bash
IFS= read -r -p 'Confirmed credential deployment: ' PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT
export PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT
IFS=: read -r PORTKEY_RELAY_SOURCE_NETWORK PORTKEY_RELAY_SOURCE_GENESIS_HASH PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS \
  <<< "$PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT"
export PORTKEY_RELAY_SOURCE_NETWORK PORTKEY_RELAY_SOURCE_GENESIS_HASH PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS
export PORTKEY_STUDENT_PROOF_SERVER_URL=http://127.0.0.1:16300
IFS= read -r -p 'Checkout event UUID: ' event_id
IFS= read -r -p 'Checkout student tier UUID: ' tier_id
IFS= read -r -p 'Buyer payment key hash: ' buyer_key_hash
student_args=("$student_file" "$PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS" "$event_id" "$tier_id" "$buyer_key_hash")
(
  set +x
  IFS= read -rs -p 'Existing local Midnight fee-wallet seed: ' PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
  printf '\n'
  export PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
  node apps/backend/scripts/credential-client.ts claim-managed "${student_args[@]}"
)
```

If the result is ambiguous, keep the same student file and arguments. Recover the original permit from finalized state with this read-only command. Absence at one snapshot can mean the transaction is still pending.

```bash
node apps/backend/scripts/credential-client.ts locate "${student_args[@]}"
```

### 4. Authorize, mint and confirm

Paste the public `permitId` into checkout. Approve the exact CIP-30 challenge and sign the one-ticket mint with the same wallet. The relay verifies the finalized permit and the wallet proof. Avoid operator `authorize` during browser checkout because it can start expiry without the browser challenge. Use the same authorization on a retry before expiry. An expired authorization is terminal. Never consume another nullifier to bypass it.

```bash
IFS= read -r -p 'Original mint transaction ID: ' mint_tx_id
curl -fsS "http://127.0.0.1:4000/api/v1/cardano/tx/$mint_tx_id"
```

Keep the transaction ID and browser recovery data even if submission times out. Use **Check confirmation** for the original transaction. Require successful script execution and three canonical blocks including the inclusion block. Verify the exact policy, matching CIP-68 suffixes, the buyer's user NFT, the script's active reference NFT, updated supply and a single consumed permit. Refresh **Passes**. See [purchase recovery](cardano-preprod.md#purchase-confirmation-and-recovery).

## Check in and redeem

1. Use synchronized clocks and the interval from event start inclusive to end exclusive. In **Passes** use the current owner wallet to authorize the gate session. The ephemeral signing key remains in browser memory. Confirm rotation across 30-second boundaries.
2. In a different browser profile sign in as assigned staff, open **Scan** and select the event and gate. Use a secure browser context for camera access or paste the exact current QR. A preview reports `verified_not_admitted`. Submit once and retain the `checkInId` from `202 pending_redemption`. While the worker is off, a second valid scan should find the same reservation. Do not grant entry twice.
3. For an explicitly approved redemption, review the isolated queue first. The worker can process **all** eligible pending reservations. Stop the normal backend cleanly. With the same operator `demo_files` array, start one instance with a process-only override. Leave the protected configuration set to false.

```bash
env -i HOME="$HOME" PATH="$PATH" CARDANO_REDEMPTION_ENABLED=true \
  node "${demo_files[@]}" apps/backend/src/server.ts
```

4. Refresh **Scan** and check that redemption is enabled. Follow the saved ID through `GET /api/v1/events/{eventId}/check-ins/{checkInId}` in the authenticated session. Wait for `redemption_confirmed` with its exact transaction ID and three canonical confirmations. Verify the transaction consumed the active TicketRef, referenced the current user NFT output through CIP-31, left that NFT in the wallet and returned the same reference NFT to the same script with a `Redeemed` datum. Confirm that another presentation cannot create a second check-in.
5. Save public transaction IDs, block hashes and confirmation counts privately for the demonstration record. Exclude mailboxes, OTPs, cookies, raw QRs, secrets and signed transaction bytes. With the worker stopped, resume ordinary startup. Staff decide physical admission separately from chain confirmation.

## Restart and recovery

- Stop the backend cleanly before backing up. Use a consistent SQLite backup including uncheckpointed WAL data. Retain the credential configuration, route pins, authorization history, browser purchase recovery and durable registry and redemption attempts. Protect backups of signed transaction bytes like the relayer key.
- Restore the same directory, keys, deployment receipt and absolute database path. Confirm the database exists **before restart** with `test -s "$D/portkey.sqlite"`. Re-run [verification](#verify-and-start), then start the ordinary backend and frontend. Never re-run provisioning as a restart step.
- Preserve pending attempts and reconcile the original transaction bytes. A missing lookup alone does not establish failure. Pause on route conflict or deeper rollback. See [check-ins](gate-checkins.md), [redemption reconciliation](gate-redemption.md#persistence-and-recovery) and [route reconciliation](cardano-preprod.md#reconcile-a-previous-destination-route).
