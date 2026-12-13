# Student eligibility and issuance on the local Midnight network

The Express backend verifies control of an approved student mailbox and reserves one credential per account, normalized mailbox, and commitment in SQLite. The issuer proves the existing Compact `registerCredential` circuit with its own witness. A student's separate client derives a commitment, keeps the student secret, and proves membership for a configured event on its dedicated local prover.

| Component | Version or location |
| --- | --- |
| Backend | Node.js 22.23.5, npm 10.9.9, existing Express, Zod, Nodemailer, and SQLite stack |
| Compact | Devtools 0.5.3, compiler 0.37.0, language 0.29.0, runtime 0.22.0 |
| Ledger 9 client | Midnight.js and testkit 6.0.0, Compact JS 6.1.0, Wallet SDK 2.0.1, Ledger v9 1.0.2 |
| Node and indexer | Node 2.1.101 on `127.0.0.1:19944`, indexer 4.4.101 on `127.0.0.1:18088/api/v4/graphql` |
| Proof servers | Existing issuer proof server 9.0.2 on `127.0.0.1:6300`, separate student proof server 9.0.2 on a free loopback port such as `16300` |

The adapter uses the v6 `submitCallTxAsync` export to capture an acknowledged transaction ID. It independently reads Ledger 9 state at a block shared by the indexer and the node's finalized chain. The development node must identify itself as `undeployed1`. Startup checks the contract address and verifies that the configured issuer secret opens the deployed issuer commitment. It binds the SQLite database to the chain genesis, contract address, and email deduplication key. [Midnight compatibility matrix](https://docs.midnight.network/relnotes/support-matrix) · [Local chain runbook](midnight-local-integration.md) · [Compact credential contract](midnight-credentials.md)

## Configure the issuer

From the repository root, install the pinned packages and generate the contract artifacts.

```bash
npm --prefix contracts/midnight ci
npm --prefix contracts/midnight run compile:credentials
npm --prefix apps/backend ci
```

Check the existing Docker containers and loopback listeners. Use the [local chain runbook](midnight-local-integration.md) for the official development wallet fixture, proof parameters, and WSL forwarding.

```bash
docker ps -a --format '{{.Names}} {{.Status}} {{.Ports}}'
ss -ltn
curl -fsS --max-time 5 http://127.0.0.1:6300/version
curl -fsS --max-time 5 http://127.0.0.1:19944 -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"system_chain","params":[]}'
curl -fsS --max-time 5 http://127.0.0.1:18088/api/v4/graphql -H 'Content-Type: application/json' \
  -d '{"query":"{ block { height } }"}'
```

In `apps/backend`, configure the [ignored `.env` file](../apps/backend/.env.example) for SMTP and sessions. Protect the file with `chmod 600 .env`. Enable student issuance by setting `STUDENT_EMAIL_DOMAINS`, `STUDENT_EMAIL_HMAC_KEY_HEX`, `PORTKEY_MIDNIGHT_CONTRACT_ADDRESS`, and `PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX`. Use independent random 32-byte values for the authentication key and the deduplication key. Set the official local wallet fixture in `PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED`. Keep the same keys, existing contract address, and database across restarts. Use one backend worker per issuer wallet and avoid issuing from another process using that wallet while the worker is active.

For an existing deployment, keep its address and original issuer secret. For a new synthetic B5.1 fixture, use an isolated environment and database with a fresh random 32-byte issuer secret. Set its reported address in that test environment only. See the [purchase permit ABI transition](purchase-permits.md#local-migration-and-recovery).

```bash
cd apps/backend
event_id=481f1b08-f664-4507-bba5-35a107a7c6bf
tier_id=13771d3c-6da4-4eb8-b0ec-38fe831c223b
npm run student:provision:devnet -- "$event_id" "$tier_id"
npm start
```

The production entry point checks actual SMTP connectivity, authentication, and TLS before listening. The test fixtures use synthetic mail delivery in memory. The HTTP readiness endpoint checks SQLite. Issuance errors are reflected in individual credential status.

## Student client and HTTP API

The browser manages local key generation, encrypted backups and recovery. The [local student companion](student-companion.md) handles permit proving after device approval. The CLI steps below remain available for terminal workflows.

The frontend client must generate 32 random bytes on the student device and derive the 32-byte commitment with the generated Compact `deriveStudentCommitment` function. Send it as 64 lowercase hexadecimal characters without a prefix. Keep the secret in student-controlled storage and retrieve the public membership tree from the indexer on the client when claiming. Obtain the path locally and pass the secret and path only to the student's trusted proving process. If the student loses their secret, B4 has no recovery or reissuance flow.

The verification drawer derives the commitment automatically. If you enrolled with the CLI, restore the original private file locally in that drawer. The following independent API example starts with a new test account. Run it from `apps/backend` and keep student storage outside the repository. See [permit recovery](funded-demo.md#optional-cli-recovery).

```bash
umask 077
state_dir="$(mktemp -d)"
commitment="$(npm --silent run student:client -- generate "$state_dir/student.secret" | jq -er .commitment)"
```

After login, use the authenticated cookie jar and CSRF token from the [backend sign-in example](../apps/backend/README.md#curl-examples). The configured frontend origin must match exactly.

```bash
read -r -p 'Approved student email: ' university_email
jq -nc --arg email "$university_email" --arg commitment "$commitment" '{email:$email,commitment:$commitment}' |
  curl --fail-with-body -sS -b "$jar" "$api/students/verification/request" \
    -H "Origin: $origin" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' --data-binary @-

read -rs -p 'Student eligibility code: ' student_otp
printf '\n'
printf '%s' "$student_otp" |
  jq -Rsc --arg email "$university_email" --arg commitment "$commitment" '{email:$email,commitment:$commitment,code:.}' |
  curl --fail-with-body -sS -b "$jar" "$api/students/verification/verify" \
    -H "Origin: $origin" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' --data-binary @-
unset student_otp

curl --fail-with-body -sS -b "$jar" "$api/students/credential" -H "Origin: $origin"
curl --fail-with-body -sS -b "$jar" "$api/students/credential/retry" \
  -H "Origin: $origin" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' -d '{}'
```

| State | Meaning |
| --- | --- |
| `unverified` | No reservation for this account |
| `pending_registration` | Verification succeeded and issuance is queued or being prepared |
| `submitted` | An acknowledged transaction is pending a finalized state read |
| `confirmed` | The commitment exists at the reported finalized block |
| `retryable_failure` | Chain access, submission, or confirmation needs reconciliation |
| `terminal_failure` | The confirmed credential tree has reached capacity |

A submission ID can be absent when its acknowledgement was lost. The confirmed block identifies the independent observation and can be later than the transaction's block. The retry endpoint accepts an empty object and schedules only the original authorized commitment. The retry window still applies. Conflict responses use a single error code for all credential conflicts. [OpenAPI specification](../apps/backend/openapi.json)

Start a separate student prover on unused port `16300` if you do not already have one. Confirm that its `/version` returns `9.0.2`. Leave the issuer prover running, and point the student CLI to the independent process.

```bash
docker run -d --name portkey-student-proof-server -p 127.0.0.1:16300:6300 midnightntwrk/proof-server:9.0.2
export PORTKEY_STUDENT_PROOF_SERVER_URL=http://127.0.0.1:16300
curl -fsS --max-time 5 "$PORTKEY_STUDENT_PROOF_SERVER_URL/version"
buyer_key_hash=11111111111111111111111111111111111111111111111111111111 # Synthetic local fixture
npm run student:client -- claim "$state_dir/student.secret" "$contract_address" "$event_id" "$tier_id" "$buyer_key_hash"
npm run student:client -- locate "$state_dir/student.secret" "$contract_address" "$event_id" "$tier_id" "$buyer_key_hash"
```

Set `contract_address` to the deployed address and export the official local genesis wallet fixture for the demo CLI. Use a separate environment for the client and keep the issuer configuration in the backend environment. If both demo processes use the same fee wallet, complete issuance and pause that backend before running a manual student claim. On distinct machines the student runs its own trusted prover. [Official proof-server instructions](https://docs.midnight.network/guides/run-proof-server)

## Verify and troubleshoot

```bash
npm --prefix contracts/midnight run compile
npm --prefix contracts/midnight run compile:credentials
npm --prefix contracts/midnight run typecheck
npm --prefix contracts/midnight run typecheck:credentials
npm --prefix contracts/midnight test
npm --prefix contracts/midnight run test:credentials
npm --prefix apps/backend run typecheck
npm --prefix apps/backend run typecheck:students:devnet
npm --prefix apps/backend test

export PORTKEY_STUDENT_PROOF_SERVER_URL=http://127.0.0.1:16300
npm --prefix apps/backend run test:students:devnet
```

The last command requires the local genesis wallet and both proof servers. It explicitly provisions one synthetic contract with an event and eligible tier, exercises real HTTP and SQLite with synthetic email, then issues and confirms a credential and starts a separate student process to claim a purchase permit. It reopens the original SQLite database and reuses the same issuer and deployment. The test reports safe receipts, checks a second account receives HTTP 409 for the reserved mailbox, and independently checks the confirmed commitment, finalized permit fields and resulting nullifier count. Routine backend and Compact tests run without proof servers.

- **Backend startup fails**. Check local node, proof server version and indexer responses, generated keys, and the deployed address and issuer secret. Preserve the previous configuration and SQLite database. A different deployment or deduplication key needs a migration before the database can be reused.
- **Confirmation times out**. The worker releases its lease and rechecks finalized state. Acknowledged transactions remain visible in status while reconciliation continues. An absent commitment can be resubmitted only after the 900-second transaction TTL and an extra two-minute allowance. A crash during submission may delay the next worker until a 20-minute lease expires. The contract rejects a duplicate insertion if an older submission reaches the chain.
- **Proof server connects but proving fails**. Check the public proving parameters separately for each prover and use the version-pinned artifact instructions in the [credential runbook](midnight-credentials.md#reproduce-the-checks).
- **Docker or the ports stop responding**. Check Docker Desktop health and host free space. Verify the existing container names and WSL forwarding before bringing services back. Keep the existing Docker resources and proof parameters.

## Eligibility and privacy assumptions

- Approve a domain only after the institution confirms its mailboxes are issued exclusively to the student cohort that qualifies and are deprovisioned appropriately. The OTP establishes mailbox control at verification time. There is no enrollment feed, affiliation renewal, email-alias mapping, or credential revocation in B4.
- Canonicalization trims surrounding whitespace and lowercases the full address. Domains use exact ASCII matching. Plus tags, dots, forwarding aliases, and multiple institutional mailboxes may refer to the same person. Deduplication is per canonical mailbox and public commitment.
- The backend persists an HMAC-SHA256 mailbox digest under a dedicated key. It stores the commitment and issuance status separately. Midnight receives the public commitment. Raw institutional addresses go to the SMTP provider for delivery. The email digest stays in the backend. If the student uses that mailbox to log in, the separate account system stores it as the login address.
- Back up the dedicated key and protect it independently of session and OTP keys. The eligibility tables omit the raw institutional address, so a new key cannot recompute stored digests. Preserve the key across restarts. Design an explicit rotation workflow that retains old-key lookups or re-verifies and migrates existing reservations.
- The API limits codes to five minutes and five attempts, with a one-minute account cooldown. Fixed 15-minute quotas allow five requests and 15 verifies per account and mailbox, and 20 requests and 60 verifies per connected IP. A new request replaces an older account challenge.
- SQLite and the blockchain commit independently. Reconciliation provides one logical registration, and a failed or ambiguous submission can consume wallet fees. The contract supports 1,024 credentials. The trusted issuer controls admission, and registered commitments, event IDs and consumed nullifiers are public.
