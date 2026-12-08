# Midnight smoke test

Run these commands in the WSL2 terminal. The reference environment is Ubuntu 20.04.6, Node.js 22.23.5, and npm 10.9.9. The smoke test uses Compact devtools 0.5.3, compiler 0.37.0, language 0.29.0, and runtime 0.22.0. The separate [devnet integration runbook](midnight-local-integration.md) uses Midnight.js 6.0.0 and proof server 9.0.2. [Midnight installation guide](https://docs.midnight.network/getting-started/installation) · [Compatibility matrix](https://docs.midnight.network/relnotes/support-matrix)

## Check the tools

Run this block from the repository root.

```bash
node --version
npm --version
compact --version
compact compile +0.37.0 --version
compact compile +0.37.0 --language-version
compact compile +0.37.0 --runtime-version
```

If compiler 0.37.0 is missing, install it with `compact update 0.37.0`.

## Compile, type-check, and execute

```bash
cd contracts/midnight
npm ci
npm ls --depth=0
npm run compile
npm run typecheck
npm test
```

`npm ci` installs the locked dependencies. Compilation writes the generated JavaScript and TypeScript declarations, circuit IR, and proving and verifying keys to `managed/counter/`. The first full build can download public proving parameters and requires a writable compiler cache. TypeScript checks the test against the emitted declarations. Node runs the generated increment circuit twice and decodes the in-memory ledger at counts `0n`, `1n`, and `2n`. [Using Compact contracts from JavaScript](https://docs.midnight.network/guides/compact-javascript-runtime) · [Private tip jar example for compiler 0.37.0](https://docs.midnight.network/tutorials/private-tip-jar/smart-contract)

## Check the running proof server

This check works from any directory. It uses the URL from `.env.example` by default. Set `MIDNIGHT_PROOF_SERVER_URL` in the shell to check a different loopback port.

```bash
curl --fail --silent --show-error --max-time 5 \
  "${MIDNIGHT_PROOF_SERVER_URL:-http://127.0.0.1:6300}/version"
```

Expect `9.0.2`. The request checks HTTP reachability and the reported version. A sandbox that isolates localhost may require running the check in the WSL host shell. [Midnight proof-server guide](https://docs.midnight.network/guides/run-proof-server)

| Check | Coverage |
| --- | --- |
| Local execution | Generated bindings load with Compact runtime 0.22.0 and execute the counter state transitions in memory. |
| Proof-server connectivity | The running service answers `/version`. |
| Real zero-knowledge proving | `npm run test:integration` sends the increment to the proof server. Compilation generates the keys used for that step. |
| On-chain execution | The integration command waits for local-chain confirmation and reads the resulting counter value through the indexer. |
