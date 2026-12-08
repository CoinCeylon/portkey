# Portkey contributor instructions

## Architecture and ownership

- `apps/frontend/` is a separate Next.js app. The frontend and Cardano teammate owns it and `contracts/cardano/`, including CIP-68 ticket issuance, ownership, capped resale, royalties, and redemption.
- The Midnight and backend owner owns `contracts/midnight/` and `apps/backend/`, including private student credentials, eligibility circuits, event-specific nullifiers, anti-bulk purchase rules, permits, authentication, the cross-chain relay, and gate security. Keep backend features in modules within one Node.js service.
- Coordinate interface changes across both owners. Put reusable client code in `packages/sdk/`, public interface types in `packages/shared-types/`, cross-component tests in `tests/`, and developer runbooks in `docs/`.

## Versions and network

- The local baseline is WSL2 Ubuntu 20.04, Node.js 22.23.5, and npm 10.9.9.
- Target Midnight Preprod (Ledger 9). Use Compact devtools 0.5.3, compiler 0.37.0, language 0.29.0, `@midnight-ntwrk/compact-runtime` 0.22.0, and proof server 9.0.2. When adding providers, use Midnight.js 6.0.0 from the `@midnightntwrk` npm scope. Check the official compatibility matrix before changing these versions together. Keep Ledger 8 dependencies out of the Midnight package. [Midnight compatibility matrix](https://docs.midnight.network/relnotes/support-matrix)
- Keep Midnight dependencies pinned and commit the package lockfile. Regenerate Compact artifacts from source with the pinned compiler and keep generated files out of Git.
- Use local execution for routine work. Public network deployments and pushes require the project owner's approval. Mainnet is out of scope. Leave existing Docker containers running and intact.

## Testing

- For Compact changes, compile, type-check, and run package tests against generated bindings and the actual runtime. Keep package tests in `contracts/midnight/test/` and use synthetic data.
- Report local contract execution, proof-server connectivity, real proof generation and verification, and on-chain execution as separate checks. See the [smoke-test runbook](docs/midnight-smoke-test.md).
- For future eligibility, relay, and gate changes, exercise rejection paths including ineligible credentials, repeated nullifiers, expired or replayed permits, and duplicate redemptions.

## Security

- Keep API keys, wallet seeds, signing keys, private witnesses, credential secrets, and personal information out of Git, logs, fixtures, and public ledger data. Review every Compact disclosure and limit public outputs to what verification needs.
- Scope nullifiers to the event. Validate chain, event, recipient, and expiry when consuming permits. Enforce single-use permits and redemption atomically. Make relay retries idempotent and account for chain confirmation and rollback.
- Use a trusted local proof server for private inputs. Keep the proof-server endpoint loopback-only. At the gate, verify redemption against authoritative chain state.
