# Midnight Ledger 9 devnet integration

The integration test deploys the existing Compact counter to an isolated `undeployed` development chain, checks that its starting count is `0`, proves and submits one increment, then queries the indexer for count `1`. It reports the contract address, transaction IDs and hashes, and block heights. The chain verifies the proof when it accepts the transaction.

| Component | Pinned version or endpoint |
| --- | --- |
| Compact compiler, language, and runtime | `0.37.0`, `0.29.0`, `0.22.0` |
| Midnight.js and testkit | `6.0.0` under `@midnightntwrk` |
| Compact JS, Wallet SDK, and Ledger | `6.1.0`, `2.0.1`, and `ledger-v9` `1.0.2` through the SDK |
| Development node | `midnightntwrk/midnight-node:2.1.101` at `127.0.0.1:19944` |
| Standalone indexer | `midnightntwrk/indexer-standalone:4.4.101` at `127.0.0.1:18088`, GraphQL `/api/v4/graphql` |
| Existing proof server | `9.0.2` at `http://127.0.0.1:6300` |

The integration uses Ledger 9 artifacts and transaction handles throughout. Official SDK packages also ship backwards-compatibility dependencies for older chains. The Hello World repository is the reference for the devnet and genesis wallet. Its provider code still uses Midnight.js 5, so Portkey takes the client API and versions from the published v6 package declarations and compatibility matrix. [Hello World example](https://github.com/midnightntwrk/example-hello-world/tree/8a3bd8b0f81df7f05e2ecb190e79cda53b5d72b9) · [Hello World guide](https://docs.midnight.network/getting-started/hello-world) · [Compatibility matrix](https://docs.midnight.network/relnotes/support-matrix)

## Run it in WSL

Inspect Docker and loopback listeners from the repository root. Check for free ports `19944` and `18088` on first startup. If a port is already used, export `PORTKEY_MIDNIGHT_NODE_PORT` or `PORTKEY_MIDNIGHT_INDEXER_PORT` with a free port. Compose and the client use those same variables.

```bash
docker ps -a --format '{{.Names}} {{.Image}} {{.Status}} {{.Ports}}'
ss -ltn
curl --fail --silent --show-error --max-time 5 \
  "${MIDNIGHT_PROOF_SERVER_URL:-http://127.0.0.1:6300}/version"
```

Expect `9.0.2` from the last command. Keep that proof server running. From `contracts/midnight`, install, compile, and start the two new services.

```bash
cd contracts/midnight
npm ci
npm run compile
npm run typecheck
npm test

export PORTKEY_MIDNIGHT_INDEXER_SECRET="$(openssl rand -hex 32)"
docker compose up -d --no-recreate --wait --wait-timeout 180
docker compose ps
```

Use the `ALICE_LOCAL_SEED` fixture in Midnight's pinned Hello World test. It belongs to the pre-funded development genesis wallet. Paste only the hex value when prompted. Use one integration run at a time because runs share that local wallet. [Official development-wallet fixture](https://github.com/midnightntwrk/example-hello-world/blob/8a3bd8b0f81df7f05e2ecb190e79cda53b5d72b9/src/test/hw.test.ts)

```bash
read -rs -p 'Local genesis seed: ' PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
printf '\n'
export PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
npm run test:integration
unset PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED
```

`src/local-network.ts` configures loopback endpoints, checks for a development chain and the expected proof server, starts and synchronizes the genesis wallet, and builds the provider bundle. Signing keys and private state from the run live in memory. `src/counter.ts` binds the compiler output to Midnight.js and exposes typed deploy and increment functions. The integration test wraps the real HTTP proof provider to count completed proof calls without logging proving inputs, then reads the ledger through the indexer after each finalized transaction. `npm test` continues to run the in-memory test by itself.

TypeScript checks the integration source and generated binding usage in strict mode. The package skips declaration-file checking because of upstream SDK and Polkadot declaration errors under `NodeNext`.

## Troubleshooting

- **Docker command times out.** Check Docker Desktop's WSL integration and verify that `docker ps` works before starting services. If only image downloads fail, fetch the same pinned images through an available registry connection, load their archives with `docker load`, then repeat Compose startup with `--pull never`.
- **Compose reports healthy services but WSL loopback refuses connections.** Check Docker Desktop's WSL port forwarding. The indexer should answer a GraphQL `block { height }` query, and the node should answer `system_chain` with `undeployed1`. Either service can use a different loopback port via the variables above.
- **Indexer stays unhealthy.** Run `docker compose logs node indexer`. The node must produce a block after genesis before the indexer starts. Check the configured ports and the `4.4.101` image tag.
- **Wallet sync or fee balancing fails.** Use the official local genesis wallet fixture and wait for the development node and indexer to be healthy. Re-run the test after checking that the dev chain is producing blocks. The wallet sync wait is two minutes.
- **`/version` responds but `/prove` times out.** Check the proof-server logs for a missing public parameter. The counter needs `bls_midnight_2p6`. The server downloads it from `srs.midnight.network` and checks its hash. If that host is unreachable from Docker, use a verified copy of the public file from the Compact cache and place it in the proof server's configured `MIDNIGHT_PP` directory. [Proof-server guide](https://docs.midnight.network/guides/run-proof-server) · [Published parameter checksums](https://github.com/midnightntwrk/midnight-ledger/blob/main/base-crypto/src/data_provider.rs)
- **Artifact or key errors.** Run `npm run compile` with compiler `0.37.0` and keep the generated manifest and `keys/` together. The manifest is verified by the filesystem ZK config provider. `npm run compile` needs access to the Compact compiler cache and may fetch public proving parameters.
