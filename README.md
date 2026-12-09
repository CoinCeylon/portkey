# Portkey

Portkey is a UniHack 2026 project for privacy-preserving, anti-scalping university and event ticketing. Midnight will verify private student eligibility and enforce event-specific purchase limits through nullifiers and purchase permits. Cardano will manage CIP-68 ticket issuance and ownership, capped resale, royalties, and on-chain redemption.

The Midnight counter has a fast [in-memory smoke test](docs/midnight-smoke-test.md) and a separate [Ledger 9 devnet integration test](docs/midnight-local-integration.md) that deploys the contract, proves an increment, and reads the resulting state through the indexer.

Portkey's Midnight credential contract registers student commitments and proves event eligibility with a private Merkle path. A contract- and event-scoped nullifier enforces one claim per credential per event. [Credential architecture and verification](docs/midnight-credentials.md)

The Node.js backend provides shared email sign-in, organiser drafts, and event-scoped staff access. [Backend setup and API runbook](apps/backend/README.md) · [OpenAPI specification](apps/backend/openapi.json)

| Directory | Purpose |
| --- | --- |
| `web/` | Existing Next.js frontend and wallet interactions |
| `apps/backend/` | Modular Node.js and TypeScript backend for authentication, the cross-chain relay, and gate security |
| `contracts/midnight/` | Compact contracts and package-local tests |
| `contracts/cardano/` | Cardano ticket contracts |
| `packages/sdk/` | Reusable client code |
| `packages/shared-types/` | Types shared across applications and packages |
| `tests/` | Cross-component integration and end-to-end tests |
| `docs/` | Developer documentation and verification runbooks |

## Foundation files

| File | Purpose |
| --- | --- |
| `README.md` | Project overview and repository map |
| `AGENTS.md` | Ownership, toolchain, testing, and security instructions |
| `LICENSE` | Apache License 2.0 terms |
| `.gitignore` | Excludes dependencies, build products, generated contracts, and local secrets |
| `.env.example` | Public development defaults for the Midnight network and local proof server |
| `contracts/midnight/package.json` | Isolated npm package with pinned direct dependencies and verification scripts |
| `contracts/midnight/package-lock.json` | Exact resolved dependency tree for `npm ci` |
| `contracts/midnight/tsconfig.json` | Strict TypeScript checking for the test and generated binding imports |
| `contracts/midnight/counter.compact` | Minimal public counter used to verify the compiler and runtime |
| `contracts/midnight/test/counter.test.ts` | Executes the generated contract and checks its ledger transitions |
| `docs/midnight-smoke-test.md` | Version checks, setup commands, and test scope |
| `.gitkeep` in reserved directories | Keeps empty directories in Git until their owners add implementation |
