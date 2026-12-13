# Portkey

### Private eligibility. Verifiable tickets. Trusted entry.

**Portkey is a privacy-preserving event ticketing platform that combines Midnight and Cardano to make student discounts fair, digital tickets independently verifiable, and event admission accountable.**

Built for **[UniHack 2026 — Blockchain for Real-World Adoption](https://www.coinceylon.com/unihack2026/)** · University of Peradeniya, Sri Lanka · [Apache 2.0](LICENSE)

[Product](#the-product) · [Demo](#demonstration) · [Why two blockchains?](#why-midnight-and-cardano) · [Adoption & business model](#real-world-adoption-and-sustainability) · [Architecture](#technical-architecture) · [Setup](#getting-started) · [Evidence](#implementation-and-verification)

## The problem

A student attending a university event should not have to hand over sensitive identity information simply to receive a discounted ticket. An organizer should not have to choose between making discounts easy to access and preventing repeated claims. And gate staff should not have to trust a static QR screenshot as proof that its presenter still owns a ticket.

Campus events bring these problems together in one transaction:

| Challenge | Consequence | Portkey's approach |
| --- | --- | --- |
| Repeated collection of student identity | Unnecessary disclosure of personal information | Verify a university mailbox once; prove eligibility privately at checkout |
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
2. Verify an approved university email address. The browser creates a private credential secret and the issuer registers its public commitment on Midnight.
3. Select a student ticket. Approve the local eligibility check and the wallet ownership challenge.
4. A Midnight proof produces a finalized, one-use purchase permit. The relay authorizes the corresponding Cardano purchase.
5. Review and sign the payment in the wallet. After confirmation, the digital ticket appears in **Passes**.
6. At the event, activate a rotating signed QR. Authorized staff validate ownership, reserve admission and track on-chain redemption.

The user does not need to manually construct a commitment, paste a permit ID or execute event registration commands. The current prototype does require a prepared local student companion and prover for private checkout.

## Demonstration

**Demo video (2–4 minutes):** pending final upload.

<!-- Replace the line above with the accessible final video link before submission. Include the recording in the official submission repository or follow the organizers' accepted video-upload instructions. -->

The demonstration is designed around a single campus event with student and general ticket tiers. The intended sequence is:

| Scene | What to demonstrate |
| --- | --- |
| Organizer | Event creation, student pricing, resale rules, payout-wallet consent and automatic dual-chain registration |
| Student | University verification, local device consent, Midnight proof, Cardano purchase and duplicate discount protection |
| Settlement & resale | Organizer payment receipt, general ticket listing and enforced price cap; secondary purchase if completed |
| Admission | Rotating QR, authorized scanner reservation, confirmed redemption and rejection of another admission |

The funded [demonstration runbook](docs/funded-demo.md) explains how to reproduce the workflow. The [verification section](#implementation-and-verification) distinguishes implementation from confirmed transactions.

## Why Midnight and Cardano?

Portkey uses the two networks for different security properties. Neither network is included simply to add a blockchain label to a conventional booking application.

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

Portkey's differentiation is the combination of **private eligibility, a single-use discount permit, programmable ticket ownership and verifiable admission** in one user journey. It is a hybrid application, not a trustless blockchain bridge: the issuer verifies mailbox access, and the Cardano validator trusts the configured relay verification key.

## Real-world adoption and sustainability

### First market: university events in Sri Lanka

University societies, student unions, faculty associations and student-led technology communities are the initial target. Organizers need to manage attendance and discounted access with limited budgets and volunteer staff. Students need a straightforward checkout and affordable tickets. These users are accessible to the team through the university community, making a small pilot more realistic than beginning with a nationwide ticket marketplace.

| Stakeholder | Adoption reason |
| --- | --- |
| Student societies and event committees | One place for pricing, inventory, staff assignment and admission records, with less dependence on reusable discount codes. |
| Students | Verify their university mailbox once and use a private credential for eligible events rather than repeatedly disclosing supporting information. |
| Gate volunteers | A browser-based scanner with event-specific authorization, short-lived codes and saved reservation history. |

### Who pays?

The proposed business model is **organizer-funded ticketing as a service**. Students would not pay a separate credential verification fee. The initial plan is to offer low-cost onboarding and charge organizers a transparent service fee on successful primary ticket sales. Optional paid plans could provide advanced reporting, multi-event management and integrations for recurring organizers.

Illustrative economics for a campus event (assumptions, not measured revenue):

| Input | Illustrative value |
| --- | ---: |
| Paid tickets | 150 |
| Average ticket price | LKR 500 |
| Gross ticket sales | LKR 75,000 |
| Proposed service fee | 2% |
| Gross Portkey service revenue | LKR 1,500 per event |

The service fee is a **proposed commercial model**, not a fee charged by the current prototype. The organizer's configured resale royalty belongs to the organizer, not Portkey. Before commercialization, the team would measure proving, transaction, hosting, email and support costs to establish a sustainable contribution margin. No revenue, partnerships or customer commitments are claimed at this stage. The prototype uses test ADA; local-currency settlement and a compliant payment experience are future product work.

### Path to adoption

| Stage | Proposed action | Evidence to collect |
| --- | --- | --- |
| Pilot | Recruit two university societies and support four small campus events. | Organizer feedback, onboarding completion and purchase success. |
| Validate | Target 200 attendees across the pilot; compare entry workflow with the organizers' existing process. | Check-in latency, exception rates, support requests and duplicate-claim/admission test results. |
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

For supported general-ticket resale, the assets enter escrow. The validator enforces the configured maximum price and applicable organizer royalty when the secondary sale completes. Student-ticket resale requires an additional platform signature; the co-signing service is currently disabled. The escrow rules govern the supported resale protocol, not every possible external asset transfer.

**Implementation:** [Aiken validator](contracts/cardano/validators/portkey_ticket.ak) · [Validator tests](contracts/cardano/validators/portkey_ticket_test.ak) · [Cardano integration](docs/cardano-preprod.md)

### 4. Signed QR and verifiable admission

The ticket holder signs a wallet challenge to authorize a temporary browser signing key. The browser produces signed QR codes for 30-second time slots. The API verifies staff scope, signature, validity interval and current on-chain ownership before creating a unique admission reservation.

An optional redemption worker persists the signed transaction before submission and reconciles its outcome with canonical Cardano evidence. A successful redemption changes the reference NFT state to `Redeemed`, while the user's NFT remains in the wallet. The scanner distinguishes a new reservation from a previous check-in and shows confirmed redemption separately from pending processing.

**Implementation:** [Gate sessions](docs/gate-sessions.md) · [Signed QR protocol](docs/gate-qr.md) · [Check-in](docs/gate-checkins.md) · [Redemption recovery](docs/gate-redemption.md)

## Implementation and verification

Portkey is an implemented hybrid prototype targeting **local Midnight Ledger 9 and Cardano Preprod**. It is not a mainnet deployment.

| Component | Implementation and evidence |
| --- | --- |
| Midnight contract | Credential registration, event/tier registration, one-use student permits and finalized-state reads; contract sources and automated tests included. |
| Event registration | Durable registration jobs, wallet consent and recovery; backend and frontend regression tests included. |
| Cardano | Aiken validator, CIP-68 issuance, general-ticket escrow and redemption transaction builders; validator and transaction tests included. |
| Product interfaces | Attendee, organizer and scanner workspaces, email OTP, wallet connection, purchase recovery and gate flows. |
| Test environment | A persistent local Midnight deployment and funded Preprod relayer/attendee wallets were prepared for the demonstration. |

### Public transaction evidence

| Operation | Status / evidence |
| --- | --- |
| Preprod wallet funding and collateral separation | Confirmed in the team's live funding check: [funding split transaction](https://preprod.cardanoscan.io/transaction/a41f2835ad3bfc8733b95a844583d9df684cef6810e3a21be775c0261ab0c346). This is infrastructure evidence, not a completed ticket purchase. |
| Midnight credential and purchase permit | Local-network functionality and automated tests documented; attach the final demo's finalized evidence. |
| Event registry and ticket mint | Implementation and test coverage included; attach the confirmed demo transaction links. |
| Gate redemption and secondary sale | Implementation and test coverage included; attach confirmation evidence only for completed live operations. |

<!-- Before submission, replace pending evidence with actual transaction hashes or finalized local-chain receipts. Record live failures or incomplete flows honestly. Do not present a submitted transaction, QR reservation or relay signature as final confirmation. -->

A complete funded purchase-to-redemption run across both ledgers has not yet been documented here with its full confirmation evidence. The funding transaction demonstrates that the test environment is funded, not that the purchase or gate flow has completed. See the [funded demo runbook](docs/funded-demo.md) for the required checks.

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

### Prerequisites

- Node.js **22.23.5** and npm **10.9.9**.
- A verified SMTP sender for live email authentication and invitations.
- For full blockchain operation: a prepared Midnight Ledger 9 node/indexer, compiled Compact bindings, separate issuer and student proof servers, configured issuer/relay keys, a funded Cardano Preprod relayer and a CIP-30 test wallet.
- A trusted Linux or WSLg desktop with Zenity for local student-device approval.
- For validator development: Aiken **1.1.24**. The application uses the checked-in Cardano blueprint.

### 1. Install dependencies on a clean checkout

Run from the repository root. Each package has its own lockfile.

```bash
npm --prefix apps/backend ci
npm --prefix web ci
npm --prefix contracts/midnight ci
```

For Midnight credential development, use Compact devtools 0.5.3, compiler 0.37.0, language 0.29.0 and runtime 0.22.0. Generate missing bindings with:

```bash
npm --prefix contracts/midnight run compile:credentials
```

See [Midnight setup](docs/midnight-credentials.md) and [local integration](docs/midnight-local-integration.md). The demo does not require recompiling or redeploying an already verified deployment.

### 2. Configure ordinary local development

The catalog and event API can run with email authentication and SQLite before blockchain services are configured. Create a private backend environment file **only on a fresh instance**. This command refuses to overwrite an existing file:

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

For ordinary development, use separate terminals:

```bash
npm --prefix apps/backend start
```

```bash
BACKEND_URL=http://127.0.0.1:4000 npm --prefix web run dev -- --hostname localhost --port 3000
```

Open [http://localhost:3000](http://localhost:3000).

```bash
curl -fsS http://127.0.0.1:4000/api/v1/health
curl -fsS http://127.0.0.1:4000/api/v1/ready
curl -fsS http://localhost:3000/api/v1/health
curl -fsS http://127.0.0.1:4000/api/v1/cardano/config
```

HTTP health does not prove that credentials, proving or purchase routes are operational. Check the individual services before running blockchain operations.

### 4. Run the funded dual-chain demonstration

Follow **[the funded demonstration runbook](docs/funded-demo.md)**, not the ordinary startup command above. Use the same protected database, deployed contract, issuer and relayer throughout a run. The six-file environment isolates the demonstration from ordinary development settings. The Preprod provider supports a Blockfrost project ID or an authorized Demeter API key; see [provider configuration](docs/cardano-preprod.md). Do not publish or commit either credential.

After provisioning and verifying the existing demo environment, start its backend with the explicit runbook configuration. In a separate local desktop terminal, start the student companion using the included launcher:

```bash
bash apps/backend/scripts/start-demo-student.sh
```

This launcher assumes the protected UniHack candidate configuration already exists. Check the companion and prover as described in [device setup](docs/student-companion.md). The local fee-wallet lease coordinates supported processes under the same OS account; it does not coordinate a separate machine using that wallet.

Register an event, wait for both required registry confirmations, verify a student credential, check the tier's purchase readiness and use a funded Preprod wallet with separate collateral. Follow the documented recovery steps on uncertain transactions. Gate redemption is deliberately off by default and should be enabled only for an approved, reviewed demonstration queue.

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

The automated suite covers protocol and transaction construction, registration recovery, credential automation, wallet challenges, purchase recovery, resale and gate behavior. Some tests use fixtures, synthetic mail or mocked network observations; they are not a substitute for live confirmations. The separate integration commands in the package guides may submit transactions.

## Security, privacy and current limitations

Portkey deliberately makes the trust boundaries explicit:

- **Eligibility:** Mailbox verification proves control of an approved inbox, not every aspect of enrollment. The issuer and email provider handle email, and the platform can correlate account and wallet activity. The proof avoids disclosure of the private credential and membership path at checkout; it does not make every transaction anonymous.
- **Cross-chain trust:** The relay verifies finalized Midnight state and signs a route-bound permit. Cardano trusts its configured verification key. Protect issuer, relay, maintenance and relayer keys separately.
- **Admission:** A copied QR can still be presented during its valid slot. Current ownership checks, expiration and a unique reservation reduce abuse. Staff decide physical entry. Pending reservation is not confirmed redemption.
- **Resale:** General-ticket escrow enforces the supported resale rules. The student resale co-signing service is disabled. External transfers are not claimed to enforce all escrow royalties.
- **Finality:** Cardano uses a three-block confirmation policy in this prototype. Deeper rollbacks and interrupted submissions require reconciliation. The current validator also permits privileged redemption without the attendee ownership reference; the supported worker checks current ownership.
- **Deployment:** Local Midnight, local proof services, test ADA, email infrastructure and a trusted provider are required for the current demonstration. No production audit, mainnet operation, commercial payment integration or measured scalability claim is made.

## Roadmap

1. Complete and document the funded end-to-end purchase, resale and redemption tests, including interrupted network operations.
2. Simplify local proof onboarding and improve secure credential storage and recovery; evaluate production-ready proof deployment without exposing student secrets.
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

**Team Portkey · University of Peradeniya**

Built for UniHack 2026 to demonstrate how privacy-preserving verification and programmable digital ownership can address a practical campus problem.

Released under the [Apache License 2.0](LICENSE).

**Portkey — your pass, your privacy.**
