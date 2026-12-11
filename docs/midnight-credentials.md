# Midnight credentials and purchase permits

Portkey's issuer registers synthetic student commitments and canonical event IDs on Midnight. A student proves membership in the credential tree and consumes one nullifier per event while recording a buyer-bound permit for an issuer-approved tier. See the [purchase permit ABI, relay signing format and migration](purchase-permits.md).

## Architecture

| Component | Responsibility |
| --- | --- |
| `contracts/midnight/portkey.compact` | Issuer authorization, depth-10 credential tree, events, tiers, and atomic purchase permit issuance |
| `contracts/midnight/src/credential-witnesses.ts` | Secure 32-byte random secrets, canonical event encoding, generated commitment functions, and typed witnesses |
| `contracts/midnight/src/portkey.ts` | Separate issuer and student clients, transaction submission, and indexer reads at an optional confirmed block |
| `contracts/midnight/test/portkey.test.ts` | Local execution against generated circuit bindings |
| `contracts/midnight/test/portkey.integration.test.ts` | Local devnet deployment, proof generation, confirmation, and independent indexer reads |

The constructor commits to the issuer's private witness in a sealed ledger field. Each registration circuit recomputes the commitment and checks it before writing. Registration appends a student commitment to a 1,024-leaf tree and records it in a set for duplicate detection. The authorized issuer assigns unique, non-nil 128-bit event IDs. The TypeScript client encodes each canonical lowercase UUID directly as a `Uint<128>`.

The student client computes its commitment with the generated Compact helper and obtains the corresponding path from an indexer snapshot. The claim circuit recomputes the commitment using the private student secret, checks equality with the private path leaf, and checks the computed root against the current ledger tree. It derives the nullifier from a purpose label, the address from `kernel.self()`, the event ID, and the student secret using Compact's typed persistent hash. Its absence check and insertion both execute in the same transaction. Fee-paying wallets and ticket tiers are outside the nullifier encoding. [Compact ledger data types](https://docs.midnight.network/compact/reference/ledger-adt) · [Compact standard library](https://docs.midnight.network/compact/standard-library)

| Visibility | Data |
| --- | --- |
| Public registration state | Issuer commitment, student commitments and their tree, and configured events and tiers |
| Public claim data | Event and tier IDs, buyer key hash, permit ID, quantity, validated tree root, consumed nullifier and usual transaction metadata |
| Private client data | Issuer secret, student secret, selected leaf as a claim witness, and membership path as a claim witness |

The registration tree and its commitments are public. The claim keeps the selected leaf private. Each identity gets its own in-memory private-state provider. Each claim has a separate private-state key, removed after completion or failure. The client fetches public state from the indexer and sends private proof inputs only to a trusted loopback proof server. Midnight.js 6's HTTP proof provider rejects redirects. The integration test reports public receipt fields only. [Managing private state with witnesses](https://docs.midnight.network/guides/private-state-witnesses) · [Proof-server guide](https://docs.midnight.network/guides/run-proof-server)

## Reproduce the checks

The milestone uses Compact compiler **0.37.0**, language **0.29.0**, runtime **0.22.0**, Midnight.js **6.0.0**, Ledger **9**, and proof server **9.0.2**. The existing counter commands remain available separately. [Compatibility matrix](https://docs.midnight.network/relnotes/support-matrix)

From the repository root, run the local execution checks.

```bash
cd contracts/midnight
npm ci
npm run compile
npm run compile:credentials
npm run typecheck
npm run typecheck:credentials
npm test
npm run test:credentials
```

The full credential compile generates the bindings, ZKIR and keys under `managed/portkey/`. If the parameter download stalls, the following commands reuse the verified public parameters already in the local proof-server image. Run them from `contracts/midnight` with the Docker client connected to its engine. [Published parameter checksums](https://github.com/midnightntwrk/midnight-ledger/blob/main/base-crypto/src/data_provider.rs)

```bash
portkey_params=$(mktemp -d)
portkey_server_params=$(docker exec portkey-proof-server printenv MIDNIGHT_PP)
for k in 10 11 12 13 14 15; do
  docker cp "portkey-proof-server:$portkey_server_params/bls_midnight_2p$k" "$portkey_params/"
done
MIDNIGHT_PP="$portkey_params" npm run compile:credentials
```

Use the existing services and the official pre-funded development wallet fixture described in the [local integration runbook](midnight-local-integration.md). From `contracts/midnight`, paste the local fixture value at the hidden prompt.

```bash
read -rs -p 'Local genesis seed: ' PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
printf '\n'
export PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
PORTKEY_STUDENT_PROOF_SERVER_URL=http://127.0.0.1:16300 npm run test:credentials:integration
unset PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
```

The devnet test deploys a new contract, registers two students and two events with eligible tiers, submits real claims, checks the indexed permits and nullifiers, and exercises a sequential duplicate and two concurrent attempts. It uses one local fee-paying wallet across the synthetic identities. A separate Ledger 9 VM test verifies two transcripts prepared from a single snapshot in both submission orders, isolating the nullifier conflict from wallet behavior.

The proof server listens at `127.0.0.1:6300`. On this WSL setup the existing temporary loopback relays serve node RPC at `127.0.0.1:19944` and the indexer at `127.0.0.1:18088`. These relays depend on the current Docker Desktop daemon network namespace and container IPs. A WSL or Docker Desktop restart can invalidate them. Use the normal Compose loopback publication when available and verify the endpoints before rerunning. [Devnet setup and troubleshooting](midnight-local-integration.md)

## Security assumptions and limits

- The issuer decides who qualifies. Each credential permits one claim per event. Email-based deduplication and unique-person checks belong to the later backend workflow.
- The issuer secret and the deployment maintenance signing key are distinct. Protect both. Issuer rotation, credential revocation, recovery, and tree rollover remain future work.
- The authoritative ledger accepts only the current root. A new registration can invalidate an in-flight claim prepared against the previous root. Re-fetch the path and rebuild the proof before retrying.
- A concurrent loser can fail during node submission. The devnet race check treats one finalized success and one indexed nullifier for that event as the invariant.
- Student secrets need a secure client-side storage and recovery policy before using real data. Losing a secret loses the ability to claim with that credential. Copying a secret shares control of the same credential and its claim allowance.
- Zero knowledge hides the selected leaf in a claim. Timing, cohort size, public event IDs, and fee-payment metadata can still correlate activity. The Midnight permit precedes Cardano authorization, minting and redemption.
