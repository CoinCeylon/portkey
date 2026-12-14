# Portkey

## 🎬 UniHack 2026 Demo Video — Team fih_portkey

**[▶ Watch the Portkey demo on Google Drive](https://drive.google.com/drive/folders/1fEayuRf-LMHwRoetvWtxnB6nL_k6S1HP)**

---

Portkey lets students prove eligibility for a discounted ticket without publishing their university email address. **Midnight** verifies eligibility and limits each credential to one discounted claim per event. **Cardano** records ticket ownership, payments and resale. At the gate, staff scan a rotating QR and check current ownership.

Built for **[UniHack 2026 — Blockchain for Real-World Adoption](https://www.coinceylon.com/unihack2026/)** · University of Peradeniya, Sri Lanka · [Apache 2.0](LICENSE)

[Product](#the-product) · [Walkthrough](#demonstration) · [Why two blockchains?](#why-midnight-and-cardano) · [Business model](#real-world-adoption-and-sustainability) · [Architecture](#technical-architecture) · [Setup](#getting-started) · [Verification](#implementation-and-verification)

## The problem

A student attending a university event should not have to hand over sensitive identity information simply to receive a discounted ticket. An organizer should not have to choose between making discounts easy to access and preventing repeated claims. And gate staff should not have to trust a static QR screenshot as proof that its presenter still owns a ticket.

The main challenges arise at checkout, during resale and at the gate.

| Challenge | Consequence | Portkey's approach |
| --- | --- | --- |
| Repeated collection of student identity | Unnecessary disclosure of personal information | Verify a university mailbox once and prove eligibility privately at checkout |
| Shared or reused discount codes | Discount abuse and unfair access | Event-specific nullifiers enforce one discounted claim per credential and event |
| Tickets represented only by platform records | Ownership and transfer depend entirely on the platform | Wallet-held CIP-68 tickets with verifiable on-chain state |
| Uncontrolled resale | Price inflation and missing organizer royalties | Programmable resale escrow with organizer-defined price limits and royalty rules |
| Copied static entry codes | Stale ownership evidence and repeated admission attempts | Short-lived signed QR codes, current ownership checks and a unique admission reservation |

Portkey brings eligibility, ownership and admission together without putting university email addresses or student secrets on a public ledger.

## The product

Portkey serves three distinct users through one web application.

| User | What they can do | Value delivered |
| --- | --- | --- |
| **Attendee** | Browse events, sign in by email, verify student status, connect a Cardano wallet, purchase a ticket and activate a gate QR. General tickets may be listed for resale. | Affordable student access, wallet-controlled tickets and private proof-based checkout. |
| **Organizer** | Create events, set ticket tiers, supply, prices and resale rules, authorize a payout wallet, register on-chain and invite gate staff. | Direct wallet payments, predictable ticket rules and controlled event operations. |
| **Gate staff** | Accept an invitation, select an assigned event and gate, scan a QR or submit its decoded payload, and track the check-in through redemption. | Authorization-aware admission and an auditable check-in record. |

### A student's journey

1. Sign in and find a student-priced campus event.
2. Select **Verify university status** and enter the code sent to an approved university mailbox. The browser creates a private credential secret and the issuer registers its public commitment on Midnight. Save the encrypted backup.
3. Connect a Cardano Preprod wallet and select a student ticket. Approve the local eligibility check and the wallet ownership challenge.
4. A Midnight proof produces a finalized, one-use purchase permit. The relay authorizes the corresponding Cardano purchase.
5. Review and sign the payment in the wallet. After confirmation, the digital ticket appears in **Passes**.
6. When admission opens, select **Passes → Active → Show QR → Activate QR**. Sign the wallet message to display the rotating code. Gate staff scan it to reserve a check-in.

The user does not need to manually construct a commitment, paste a permit ID or execute event registration commands. The current prototype does require a prepared local student companion and prover for private checkout.

## Demonstration

The [UniHack demo](https://drive.google.com/drive/folders/1fEayuRf-LMHwRoetvWtxnB6nL_k6S1HP) follows one campus event with student and general tickets.

| Scene | What to look for |
| --- | --- |
| Organizer | Event creation, student pricing, resale rules, payout-wallet consent and automatic dual-chain registration |
| Student | University verification, local device consent, Midnight proof, Cardano purchase and duplicate discount protection |
| Payment and resale | Organizer payout, the price cap on a general ticket, listing in escrow and cancellation of the listing |
| Admission | Wallet approval, a rotating QR, an authorized scanner and a saved check-in reservation |

To reproduce the workflow, follow the [funded demonstration runbook](docs/funded-demo.md). See [verification results](#implementation-and-verification) for the distinction between a reserved check-in and confirmed redemption.

## Why Midnight and Cardano?

Midnight answers whether the buyer qualifies for the discount. Cardano answers who owns the ticket and whether it can be sold or redeemed.

| Responsibility | Technology | Why it belongs there |
| --- | --- | --- |
| Private student eligibility | **Midnight / Compact** | Verify membership in an issuer-maintained credential set without disclosing the private student secret or membership path to the platform. |
| Discount uniqueness | **Midnight** | Consume an event-specific nullifier, independent of the student's public identity or selected student tier. |
| Cross-chain authorization | **Finality-aware Ed25519 relay** | Bind the finalized permit to a particular buyer, event, tier, destination and validity interval. |
| Ticket issuance and supply | **Cardano / Aiken** | Enforce event registry rules, authorized minting and permit consumption through validator-controlled state transitions. |
| Ownership, payment and resale | **Cardano / CIP-68** | Represent tickets as wallet-owned assets, settle payments and enforce escrow resale terms. |
| Admission and redemption | **Cardano + authorized gate API** | Check current ownership and record the ticket's redemption as a verifiable state change. |

**Why not just a database?** A conventional platform can implement discount and admission policies, but users and independent participants must trust its records. Portkey adds cryptographically verifiable eligibility, wallet ownership and on-chain ticket state while retaining a practical backend for email delivery, event discovery and authorized staff operations.

**Why not just an NFT ticket?** An NFT alone does not establish private student eligibility or prevent the same credential from claiming several discounted tickets. Midnight provides that missing authorization layer. A rotating QR and admission reservation address the difference between holding an NFT and presenting it at a real venue.

The two networks communicate through a trusted relay. The issuer verifies mailbox access, and the Cardano validator trusts the configured relay verification key.

## Real-world adoption and sustainability

### University events in Sri Lanka

University societies, student unions, faculty associations and student-led technology communities are the initial target. Organizers need to manage attendance and discounted access with limited budgets and volunteer staff. Students need a straightforward checkout and affordable tickets. These users are accessible to the team through the university community, making a small pilot more realistic than beginning with a nationwide ticket marketplace.

| Stakeholder | Adoption reason |
| --- | --- |
| Student societies and event committees | One place for pricing, inventory, staff assignment and admission records, with less dependence on reusable discount codes. |
| Students | Verify their university mailbox once and use a private credential for eligible events rather than repeatedly disclosing supporting information. |
| Gate volunteers | A browser-based scanner with event-specific authorization, short-lived codes and saved reservation history. |

### Who pays?

The proposed business model is **organizer-funded ticketing as a service**. Students would not pay a separate credential verification fee. The initial plan is to offer low-cost onboarding and charge organizers a transparent service fee on successful primary ticket sales. Optional paid plans could provide advanced reporting, multi-event management and integrations for recurring organizers.

The following example estimates revenue for a campus event.

| Input | Illustrative value |
| --- | ---: |
| Paid tickets | 150 |
| Average ticket price | LKR 500 |
| Gross ticket sales | LKR 75,000 |
| Proposed service fee | 2% |
| Gross Portkey service revenue | LKR 1,500 per event |

The prototype uses test ADA and charges no service fee. Resale royalties go to the organizer. Before introducing local-currency payments, the team would assess compliance requirements and measure proving, transaction, hosting, email and support costs. The figures above are estimates only.

### Path to adoption

| Stage | Proposed action | Evidence to collect |
| --- | --- | --- |
| Pilot | Recruit two university societies and support four small campus events. | Organizer feedback, onboarding completion and purchase success. |
| Validate | Target 200 attendees across the pilot and compare entry with the organizers' existing process. | Check-in latency, exception rates, support requests and duplicate-claim/admission test results. |
| Sustain | Test whether organizers would use Portkey again and accept a transparent service fee. | Repeat bookings, willingness to pay and actual unit costs. |
| Expand | Extend approved university domains and organizer onboarding to other institutions, workshops and conferences. | Repeat usage and operational reliability across different venues. |

These are proposed pilot targets, not existing traction. Initial success criteria are at least 90% completion of university verification among eligible pilot participants, a median successful scan-to-reservation time below five seconds on a suitable connection (separate from blockchain confirmation), no duplicate confirmed admissions in tested scenarios, and documented willingness to reuse the product. The team would revise these targets using pilot feedback.

A key anticipated adoption barrier is wallet and local proving setup. A production roadmap therefore prioritizes simpler secure onboarding and reliable proving before wider distribution.

## Technical architecture

```mermaid
flowchart TD
    Host[Organizer] --> Web[Next.js application]
    Buyer[Attendee] --> Web
    Staff[Gate staff] --> Web
    Web <-->|CIP-30 consent and signing| Wallet[Cardano wallet]
    Web <-->|Same-origin API| API[Express API]
    API <--> DB[(SQLite)]
    API --> SMTP[Email verification and invitations]
    Web -->|Local device approval| Companion[Student companion]
    Companion -->|Private proof inputs| StudentProver[Student prover]
    Companion -->|Claim permit| MN[Midnight Ledger 9]
    Companion -.->|Public permit ID| Web
    API --> Issuer[Midnight issuer]
    Issuer --> IssuerProver[Issuer prover]
    Issuer --> MN
    API --> Registration[Durable event registration worker]
    Registration --> Issuer
    Registration --> ADA[Cardano Preprod]
    MN -->|Finalized permit| Relay[Purchase relay]
    Relay <-->|Recovery and authorization| DB
    Relay -->|Ed25519 authorization| API
    API <-->|Provider reads and submissions| ADA
    Web -->|Wallet-signed transaction| API
    API --> Redemption[Opt-in redemption worker]
    Redemption --> ADA
```

### 1. Credential issuance and private eligibility

The browser generates a private student secret and derives its commitment. A separate email OTP verifies access to an approved university mailbox. The backend uses a keyed email digest to prevent duplicate enrollment and the configured issuer inserts the commitment into a Midnight Merkle tree. An encrypted backup supports credential recovery.

At checkout, the trusted local student companion and its dedicated prover establish membership and derive an event-specific nullifier. The Compact contract consumes the nullifier once across the event's student tiers and records a permit bound to the event, tier and buyer's Cardano payment key hash. The secret and membership path remain within the local student proving environment. The public permit does not reserve Cardano inventory.

**Implementation:** [Compact contract](contracts/midnight/portkey.compact) · [Student eligibility](docs/student-eligibility.md) · [Local companion](docs/student-companion.md)

### 2. Durable registration and cross-chain authorization

An organizer requests registration once and approves a payout-wallet data signature. A persistent registration job freezes relevant event terms, registers the required Midnight event and tiers, checks finality, then creates the Cardano registry using the configured relayer. General-only events skip Midnight. The UI can recover job progress after a refresh.

For a student purchase, the relay validates the finalized Midnight permit and pinned event route. It signs a 258-byte authorization binding the source and destination, buyer, event and tier terms, and expiry. Recovery uses the existing authorization and its original expiry rather than minting additional permissions. The Cardano validator verifies the relay signature and consumes the permit during minting.

**Implementation:** [Registration worker](apps/backend/src/registration-worker.ts) · [Permit specification](docs/purchase-permits.md) · [Purchase API](docs/purchase-api.md)

### 3. Programmable ticket ownership and resale

The Cardano event registry maintains tier supply and consumed permits. Each CIP-68 ticket pairs a user NFT held by the buyer with a reference NFT carrying validator-controlled ticket state. The buyer signs the purchase, and the transaction settles the ticket payment to the organizer's configured payout credential.

Listing a general ticket moves both assets into escrow and disables its entry QR. To cancel an unsold listing, select **Passes → Listed → Keep ticket** and confirm the transaction in the wallet. The ticket returns to **Active** after confirmation. For a completed resale, the validator enforces the configured maximum price and applicable organizer royalty. Student-ticket resale requires an additional platform signature and is currently disabled.

**Implementation:** [Aiken validator](contracts/cardano/validators/portkey_ticket.ak) · [Validator tests](contracts/cardano/validators/portkey_ticket_test.ak) · [Cardano integration](docs/cardano-preprod.md)

### 4. Signed QR and verifiable admission

The ticket holder signs a wallet message to authorize a temporary browser signing key. Activation checks Cardano ownership without submitting a payment. The browser signs a new QR every 30 seconds. A copied code expires when its slot ends. The scanner checks staff permissions, the signature, the time window and current Cardano ownership before creating a unique reservation.

**Awaiting blockchain redemption** means the reservation is saved. The redemption worker is off by default. When enabled, it saves the signed transaction before submission and verifies the result against the canonical Cardano chain. Confirmed redemption marks the reference NFT as `Redeemed` while the user's NFT remains in the wallet.

**Implementation:** [Gate sessions](docs/gate-sessions.md) · [Signed QR protocol](docs/gate-qr.md) · [Check-in](docs/gate-checkins.md) · [Redemption recovery](docs/gate-redemption.md)

## Implementation and verification

Portkey is an implemented hybrid prototype targeting **local Midnight Ledger 9 and Cardano Preprod**. It is not a mainnet deployment.

| Component | Implementation and evidence |
| --- | --- |
| Midnight contract | Contract code and tests cover credential registration, event and tier registration, single-use student permits and finalized state reads. |
| Event registration | Backend and frontend tests cover registration jobs, wallet consent and recovery. |
| Cardano | Validator and transaction tests cover CIP-68 issuance, general-ticket escrow and redemption. |
| Product interfaces | Attendee, organizer and scanner workspaces, email OTP, wallet connection, purchase recovery and gate flows. |
| Test environment | A persistent local Midnight deployment and funded Preprod relayer/attendee wallets were prepared for the demonstration. |

### What the team verified

The team verified [wallet funding and collateral separation](https://preprod.cardanoscan.io/transaction/a41f2835ad3bfc8733b95a844583d9df684cef6810e3a21be775c0261ab0c346) on Cardano Preprod. In the demo, a general ticket was minted, listed for resale and returned to the holder when the listing was cancelled. The scanner then recorded a check-in reservation for that ticket.

The reservation was still pending blockchain redemption at the last check. A completed secondary sale and a fully confirmed student purchase through redemption remain unverified. The [funded demo runbook](docs/funded-demo.md) describes the evidence required for each step.

## Repository and technology stack

| Component | Stack / responsibility |
| --- | --- |
| [Web application](web/) | Next.js 16, React 19, TypeScript, Tailwind CSS, Mesh, Web Crypto, camera-based QR scanning |
| [Backend](apps/backend/) | Node.js 22, Express, SQLite, Nodemailer, registration and issuance workers, purchase relay, gate authorization |
| [Midnight](contracts/midnight/) | Compact, Midnight.js 6, Ledger 9, private witnesses, proof clients and local fee-wallet coordination |
| [Cardano](contracts/cardano/) | Aiken, Plutus V3, CIP-68 tickets, CIP-30 wallet integration and Preprod provider access |
| [Shared SDK](packages/sdk/) and [types](packages/shared-types/) | Encodings, proof and authorization formats, validator blueprint, wallet and gate helpers |
| [Tests](tests/) and [docs](docs/) | Cross-component fixtures, protocol tests, configuration and reproducible operating guides |

## Getting started

**Choose your setup first.** For a fresh local checkout, follow steps 1–3 to run email sign-in, the catalog and event management. If you already have the funded demo environment, go directly to [Verify and start](docs/funded-demo.md#verify-and-start) in the runbook. It uses a separate database and six protected configuration files.

### Prerequisites

- Node.js **22.23.5** and npm **10.9.9**.
- A verified SMTP sender for live email authentication and invitations.
- The funded student demo also requires a Midnight Ledger 9 node and indexer, compiled Compact bindings, separate issuer and student proof servers, configured issuer and relay keys, a funded Cardano Preprod relayer and a CIP-30 test wallet.
- Student checkout requires a trusted Linux or WSLg desktop with Zenity for local approval.
- Validator development uses Aiken **1.1.24**. The application uses the checked-in Cardano blueprint.

### 1. Install dependencies on a clean checkout

Run from the repository root. Each package has its own lockfile.

```bash
npm --prefix apps/backend ci
npm --prefix web ci
npm --prefix contracts/midnight ci
```

**For Midnight development only**, use Compact devtools 0.5.3, compiler 0.37.0, language 0.29.0 and runtime 0.22.0. Run this command if the generated bindings are missing.

```bash
npm --prefix contracts/midnight run compile:credentials
```

See [Midnight setup](docs/midnight-credentials.md) and [local integration](docs/midnight-local-integration.md). The demo does not require recompiling or redeploying an already verified deployment.

### 2. Configure ordinary local development

The catalog and event API can run with email authentication and SQLite before blockchain services are configured. Create a private backend environment file **only on a fresh instance**. The following command refuses to overwrite an existing file.

```bash
(
  umask 077
  cd apps/backend || exit 1
  node --input-type=module -e '
    import { randomBytes } from "node:crypto";
    import { readFileSync, writeFileSync } from "node:fs";
    const settings = readFileSync(".env.example", "utf8")
      .replace(/^AUTH_KEY_HEX=$/m, "AUTH_KEY_HEX=" + randomBytes(32).toString("hex"));
    writeFileSync(".env", settings, { flag: "wx", mode: 0o600 });
  '
)
```

Edit the private file using [the backend environment reference](apps/backend/.env.example). Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `FRONTEND_ORIGIN=http://localhost:3000` and a persistent `DATABASE_PATH`. Startup verifies SMTP and applies SQLite migrations. Preserve the existing auth key and database when resuming a deployment.

### 3. Start the web and API services

For ordinary development, start the API in one terminal and the web app in another. Run both commands from the repository root.

```bash
npm --prefix apps/backend start
```

```bash
BACKEND_URL=http://127.0.0.1:4000 npm --prefix web run dev -- --hostname localhost --port 3000
```

Open [http://localhost:3000](http://localhost:3000). Use the same browser profile and URL throughout checkout so the browser can access your saved student credential. In a third terminal, check the API, database, web proxy and Cardano configuration.

```bash
curl -fsS http://127.0.0.1:4000/api/v1/health
curl -fsS http://127.0.0.1:4000/api/v1/ready
curl -fsS http://localhost:3000/api/v1/health
curl -fsS http://127.0.0.1:4000/api/v1/cardano/config
```

Expect `ok` from both health endpoints and `ready` from the database readiness endpoint. Cardano can report `enabled: false` during ordinary development. For a funded run, verify that Cardano is enabled on Preprod and check the Midnight services separately.

### 4. Run the funded dual-chain demonstration

Follow the **[funded demonstration runbook](docs/funded-demo.md)** for the API and web startup commands. Use the same protected database, deployed contract, issuer and relayer throughout a run. The [Preprod provider](docs/cardano-preprod.md) supports a Blockfrost project ID or an authorized Demeter API key. Keep both credentials private.

After starting the API and web app, launch the student companion in a separate terminal on the attendee's desktop.

```bash
bash apps/backend/scripts/start-demo-student.sh
```

The launcher reads the protected UniHack candidate configuration. Check the companion and prover as described in [device setup](docs/student-companion.md). Run all processes that share the Midnight fee wallet under the same OS account on one machine so they can coordinate access.

Use separate browser profiles for the organizer, attendee and scanner. **Listing** makes an event visible in the catalog. **Register on-chain** authorizes the event and its tiers for blockchain purchases. For a student purchase, wait for both networks to confirm registration, verify the credential and check the tier's purchase readiness. Use a funded Preprod wallet with separate 5 tADA collateral. If a transaction outcome is uncertain, follow the [recovery steps](docs/funded-demo.md#restart-and-recovery) before retrying. Enable redemption only after reviewing the queue and obtaining approval.

### 5. Run automated checks

```bash
npm --prefix apps/backend run typecheck
npm --prefix apps/backend test
npm --prefix contracts/midnight run typecheck:credentials
npm --prefix contracts/midnight run test:credentials
npm --prefix contracts/midnight run typecheck:companion
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test --experimental-test-isolation=none web/test/*.test.ts
npm --prefix web run lint
(cd contracts/cardano && aiken check)
```

The automated suite covers transaction construction, registration recovery, credential issuance, wallet challenges, purchase recovery, resale and gate behavior. Some tests use fixtures, synthetic mail or simulated network responses. Live confirmation requires separate checks. Integration commands in the package guides may submit transactions.

## Security, privacy and current limitations

- **Eligibility** — Mailbox verification proves control of an approved inbox. It cannot independently establish current enrollment. The proof keeps the private credential and membership path out of checkout, but the platform can still correlate account and wallet activity.
- **Cross-chain trust** — The relay verifies finalized Midnight state and signs a purchase authorization. Cardano trusts its configured verification key. Protect issuer, relay, maintenance and relayer keys separately.
- **Admission** — Someone can present a copied QR during its valid slot. Ownership checks, expiry and unique reservations reduce abuse. Staff decide physical entry.
- **Resale** — General-ticket escrow enforces price limits and royalties within Portkey. External transfers may bypass those rules. Student resale is disabled.
- **Finality** — The prototype requires three Cardano confirmations. Deeper rollbacks and interrupted submissions require reconciliation. The validator permits privileged redemption without the attendee ownership reference. The supported worker checks current ownership.
- **Deployment** — The demo requires local Midnight services, local provers, test ADA, email infrastructure and a trusted provider. Production security review, mainnet deployment and scalability testing remain outside the prototype.

## Roadmap

1. Complete and document the funded end-to-end purchase, resale and redemption tests, including interrupted network operations.
2. Simplify local proof setup, improve credential storage and recovery, and evaluate production proving options that protect student secrets.
3. Run campus pilots, measure the adoption and cost assumptions, and improve support for entry exceptions and recovery.
4. Harden authority management, undertake independent security review, test rollback and concurrency handling, and evaluate compliant local-currency payment options before a production launch.

## Technical reference

- [Backend setup](apps/backend/README.md) and [OpenAPI specification](apps/backend/openapi.json)
- [Student eligibility](docs/student-eligibility.md), [Midnight contract development](docs/midnight-credentials.md), [student companion](docs/student-companion.md)
- [Purchase permits](docs/purchase-permits.md), [relay](docs/purchase-relay.md), [purchase API](docs/purchase-api.md)
- [Cardano Preprod](docs/cardano-preprod.md), [wallet verification](docs/wallet-verification.md)
- [Gate sessions](docs/gate-sessions.md), [QR protocol](docs/gate-qr.md), [check-ins](docs/gate-checkins.md), [redemption](docs/gate-redemption.md)
- [Funded demonstration](docs/funded-demo.md)

## Team and license

**Team fih_portkey · University of Peradeniya**

Built for UniHack 2026 to demonstrate how privacy-preserving verification and programmable digital ownership can address a practical campus problem.

Released under the [Apache License 2.0](LICENSE).

**Portkey — your pass, your privacy.**
