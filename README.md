# Portkey

**Private student discounts, wallet-owned tickets and verifiable entry.**

Portkey is a UniHack 2026 ticketing application for campus events. A student can prove eligibility for a discounted ticket without publishing a university email address. Organizers set ticket supply, resale rules and gate assignments. Door staff can check current ownership and track redemption from a browser.

## Why Portkey?

A student discount creates a difficult choice at checkout. Collecting identity documents for every event exposes personal data, while sharing a discount code lets one buyer take many tickets. After a sale, a static QR screenshot can circulate independently of the ticket.

Portkey separates the evidence needed at each step. An issuer verifies control of a university mailbox once. A zero-knowledge proof authorizes one student purchase per credential and event. The buyer receives a Cardano ticket, and the scanner checks a short-lived signature against current ownership.

## Using Portkey

| Role | Journey |
| --- | --- |
| Attendee | Sign in by email, browse listed events and connect a Cardano wallet. For a student tier, verify a university mailbox and approve the local student pass check when prompted. Review payment in the wallet, then activate a rotating QR from **Passes** during the event. |
| Organizer | Create an event with general or student tiers, prices, capacity and resale terms. Select **Register on-chain** and approve the payout wallet signature. Follow registration in Manage Event and assign staff to gates. Listing controls discovery separately from purchase readiness. |
| Scanner | Sign in with an assigned account, select the event and gate, then scan with the camera or paste the exact QR. Follow the saved check-in through redemption. A previous reservation is shown as history. |

## How it works

```mermaid
flowchart LR
    Host["Organizer"] --> Web["Next.js web app"]
    Buyer["Attendee"] --> Web
    Staff["Scanner"] --> Web
    Web <-->|"CIP-30 consent and signing"| Wallet["Cardano wallet"]
    Web <-->|"Same-origin API"| API["Express API"]
    API <--> DB[("SQLite")]
    API -->|"Email codes"| SMTP["SMTP"]
    Web -->|"Device approval"| Companion["Local student companion"]
    Companion -->|"Private proof"| Student["Student prover"]
    Companion -->|"Claim permit"| MN["Midnight Ledger 9"]
    Companion -.->|"Public permit ID"| Web
    API -->|"Credential issuance"| Issuer["Midnight issuer"]
    API --> Registration["Durable event registration worker"]
    Registration -->|"Student events and tiers"| Issuer
    Registration -->|"Registry and confirmation"| ADA
    Issuer --> Prover["Issuer prover"]
    Issuer --> MN
    MN -->|"Finalized state"| Relay["Purchase relay in Express"]
    Relay -->|"Ed25519 authorization"| API
    Relay <--> DB
    API <-->|"Blockfrost reads and submissions"| ADA["Cardano Preprod"]
    API --> Worker["Opt-in redemption worker"]
    Worker --> ADA
```

### Midnight proves eligibility

During university verification the browser creates a private student pass and derives its public commitment. The student can export an encrypted backup or restore an existing pass. The backend checks a separate university email code against an approved domain and uses a keyed digest to prevent duplicate enrollment. The issuer registers the commitment in a Midnight Merkle tree.

At checkout the [student companion](docs/student-companion.md) on the same computer uses a dedicated local prover to prove membership and derive an event-specific nullifier. The contract consumes that nullifier once across all student tiers for the event. It records a permit for one ticket, bound to the event, tier and buyer’s Cardano payment key hash. The private secret and membership path stay with the student and their prover.

### The relay connects the two ledgers

Checkout obtains the public permit ID automatically and the student approves a wallet challenge. The relay checks the finalized Midnight permit and the event’s pinned route, then signs a 258-byte message with Ed25519. The message binds the source, destination, buyer, ticket terms and expiry. Retries recover the same authorization with its original expiry.

The Cardano validator trusts the registered relay key. It checks the signature and consumes the permit identity during minting. This design lets Midnight handle private eligibility while Cardano wallets hold and transfer the ticket. The browser builds the purchase and asks the wallet to sign it. A signed authorization still needs a successful, confirmed transaction.

### Cardano tracks ownership and entry

- **Issuance.** An event registry tracks tier supply and used permits. Each CIP-68 ticket pairs a user NFT in the buyer’s wallet with a reference NFT whose script datum holds the ticket state.
- **Resale.** Listing places both assets in escrow. The validator enforces the event’s resale cap and applicable organizer royalty. General tickets can use this flow. Student resale requires an additional platform signature, and that co-signing service is disabled.
- **Admission.** Wallet consent binds a temporary browser signing key to a gate session. The browser signs a QR for each 30-second slot. The API checks staff scope, signature, time and authoritative ownership, then reserves the ticket atomically. The opt-in worker persists the signed redemption before broadcast and reconciles the reference NFT’s transition to `Redeemed`. The user NFT remains in the wallet.

## Repository and stack

| Path | Technology and responsibility |
| --- | --- |
| [web](web/) | Next.js 16, React 19, TypeScript, Tailwind CSS, Mesh, Web Crypto and camera scanning |
| [apps/backend](apps/backend/) | One Node.js 22 service with Express, SQLite, Nodemailer, credential issuance, relay and gate processing |
| [contracts/midnight](contracts/midnight/) | Compact, Midnight.js 6 and Ledger 9 contracts, witnesses and local proof clients |
| [contracts/cardano](contracts/cardano/) | Aiken and Plutus V3 validator for registration, minting, resale and redemption |
| [packages/sdk](packages/sdk/) and [shared types](packages/shared-types/) | Shared encodings, wallet and QR helpers, Cardano blueprint and interface types |
| [tests](tests/) and [docs](docs/) | Cross-component fixtures and technical runbooks |

## Getting started

### Install on a clean checkout

Use Node.js 22.23.5 and npm 10.9.9. Run commands from the repository root. Each package has its own lockfile. Skip installation when the pinned dependencies are already present.

```bash
npm --prefix apps/backend ci
npm --prefix web ci
npm --prefix contracts/midnight ci
```

The catalog and event API can run with email authentication and SQLite alone. To work with credentials, install Compact devtools 0.5.3 and compiler 0.37.0 for language 0.29.0 and runtime 0.22.0. Generate missing bindings locally with `npm --prefix contracts/midnight run compile:credentials`. See the [Midnight setup](docs/midnight-credentials.md) and [local network guide](docs/midnight-local-integration.md). The app uses the checked-in Cardano blueprint. Validator development uses Aiken v1.1.24.

### Configure the API

For a new local instance, create a private file once. Keep existing configurations and databases intact.

```bash
(
  umask 077
  cd apps/backend || exit 1
  node --input-type=module -e '
    import { randomBytes } from "node:crypto"
    import { readFileSync, writeFileSync } from "node:fs"
    const settings = readFileSync(".env.example", "utf8")
      .replace(/^AUTH_KEY_HEX=$/m, "AUTH_KEY_HEX=" + randomBytes(32).toString("hex"))
    writeFileSync(".env", settings, { flag: "wx", mode: 0o600 })
  '
)
```

Edit [the backend settings](apps/backend/.env.example) in your private `apps/backend/.env` copy. Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` and `SMTP_FROM` for a verified sender. Startup verifies SMTP over TLS. Use `FRONTEND_ORIGIN=http://localhost:3000` and one persistent `DATABASE_PATH` for both HTTP and operator commands. Startup applies SQLite migrations. Keep the auth key stable and back up existing data first.

For a funded run, follow the **[demonstration runbook](docs/funded-demo.md)**. It covers the isolated configuration, issuer and prover separation, dedicated relayer setup and funding checks, deployment recovery and the complete purchase and redemption procedure. Use its explicit environment commands for that instance.

### Start the local applications

Use these defaults only for ordinary development. For the isolated demonstration, use the [six-file startup commands](docs/funded-demo.md#verify-and-start) instead. Run each application in a separate terminal.

```bash
npm --prefix apps/backend start
```

```bash
BACKEND_URL=http://127.0.0.1:4000 npm --prefix web run dev -- --hostname localhost --port 3000
```

Open [localhost:3000](http://localhost:3000). Next.js proxies `/api/v1` to the backend. Check HTTP, SQLite and the frontend proxy independently.

```bash
curl -fsS http://127.0.0.1:4000/api/v1/health
curl -fsS http://127.0.0.1:4000/api/v1/ready
curl -fsS http://localhost:3000/api/v1/health
curl -fsS http://127.0.0.1:4000/api/v1/cardano/config
```

Student purchases require a prepared Linux or WSLg desktop running the trusted local companion and student prover. See the [device setup](docs/student-companion.md). A healthy API can still have blockchain services disabled. Before selling a student ticket, check the confirmed registry, the tier’s purchase readiness and the attendee’s confirmed credential on the same Midnight deployment.

### Run local checks

The credential tests use generated Compact bindings. Backend tests use local HTTP listeners and synthetic mail. The separate devnet integration commands in the package guides can submit transactions.

```bash
npm --prefix apps/backend run typecheck
npm --prefix apps/backend test
npm --prefix contracts/midnight run typecheck:credentials
npm --prefix contracts/midnight run test:credentials
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test --experimental-test-isolation=none web/test/*.test.ts
npm --prefix web run lint
(cd contracts/cardano && aiken check)
```

## Security and demonstration scope

The demonstration targets a local Midnight Ledger 9 network and Cardano Preprod with test ADA. Local tests cover contract execution, wallet challenges, transaction construction and gate recovery. A funded purchase through confirmed redemption across both ledgers remains unverified.

- Mailbox verification establishes access to an approved inbox. The issuer and SMTP provider handle email, and the backend can correlate account and wallet activity. A permit’s buyer hash and ticket terms are public.
- Protect issuer, relay, maintenance and relayer keys separately. Use trusted loopback provers. The application relies on the configured node, indexer, relay and Blockfrost evidence.
- A copied QR can be presented during its valid slot. A reservation prevents a second check-in. Staff make the physical admission decision. Redemption is off by default with `CARDANO_REDEMPTION_ENABLED=false`.
- The worker references the attendee’s current ownership output. The validator also permits privileged redemptions without that reference. Monitor deeper rollbacks beyond the three-block confirmation policy.

## Technical guides

- [Backend setup](apps/backend/README.md) and [OpenAPI](apps/backend/openapi.json)
- [Student eligibility](docs/student-eligibility.md), [permit format](docs/purchase-permits.md) and [purchase API](docs/purchase-api.md)
- [Cardano Preprod](docs/cardano-preprod.md) and [wallet verification](docs/wallet-verification.md)
- [Gate sessions](docs/gate-sessions.md), [signed QR](docs/gate-qr.md), [check-in](docs/gate-checkins.md) and [redemption recovery](docs/gate-redemption.md)

## License

Portkey is released under the [Apache License 2.0](LICENSE).
