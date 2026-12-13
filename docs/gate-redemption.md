# Durable Cardano redemption

The backend processes a persisted gate check-in through a trusted Cardano provider. The checked-in ticket is keyed by the destination Shelley genesis hash, minting policy and exact admission asset name. Migration 009 adds a one-to-one redemption row and preserves the original check-in and its unique key. The real Preprod ownership provider is available with verified Cardano configuration. The production redemption provider and worker remain pending for B8.1c. Synthetic providers run only in isolated backend tests. [Ownership provider](gate-sessions.md#ownership-provider)

## Lifecycle

| Persisted state | Meaning |
| --- | --- |
| `pending_redemption` | A reservation exists. An unavailable provider or insufficient evidence before preparation keeps it pending. |
| `redemption_prepared` | The transaction ID, validity deadline and durable recovery reference are committed. |
| `redemption_submitting` | The worker committed the submission-start marker. Broadcast may have occurred. |
| `redemption_submitted` | The provider acknowledged broadcast or found the transaction awaiting confirmation. |
| `redemption_uncertain` | The prepared transaction remains under reconciliation after an ambiguous response, adverse observation or insufficient confirmation depth. |
| `redemption_confirmed` | The expected transaction performed the intended ticket transition on the configured canonical chain at the required depth. |
| `redemption_failed` | A new submission was disallowed, or the provider established an authoritative terminal outcome. |
| `redemption_conflict` | A different transaction canonically redeemed the same ticket at the required depth. |

New check-in POSTs return `202 pending_redemption`. Authorized GETs and applicable duplicate responses read the persisted lifecycle. The API can return the prepared `transactionId` and the first `submissionStartedAtUnixMs` before a broadcast is acknowledged. A confirmed record adds `confirmation` with the expected transaction ID, canonical inclusion block height and hash, and confirmation count at settlement. A failure may carry a sanitized reason. A confirmed ticket transition provides chain evidence. Physical entry is a separate operational action, and repeated lookups convey no new admission permission. [Check-in API](gate-checkins.md)

## Provider integration

Implement `TicketRedemptionProvider` and supply it as the optional `gateRedemption` configuration to `createApp`. Set the exact canonical route and a positive integer `minimumConfirmations`. Use the same route, depth policy and authoritative backend across all workers that share the SQLite database. Trusted internal code can call `app.locals.gateRedemption.processOne()`. Each call handles at most one due reservation and returns false when work is idle or configuration is unavailable. There is no HTTP mutation route. [Provider types](../apps/backend/src/ticket-redemption.ts)

Every call takes the full reservation binding and an abort signal. The binding carries the check-in and stable attempt IDs, network genesis hash, policy, exact asset bytes, event and tier IDs, verified owner payment key hash, and reservation ownership block and time.

| Operation | Adapter obligation |
| --- | --- |
| `inspect(binding, signal)` | Identify the exact token on the configured network. Report availability and current owner, ineligibility, prior redemption with inclusion evidence, or uncertainty. |
| `prepare(binding, observation, signal)` | Validate the fresh observation and authorize and build the exact transition. Persist the immutable, recoverable transaction idempotently by attempt ID. Return its canonical transaction ID, validity deadline and opaque non-secret reference of 1–192 URL-safe characters matching `[A-Za-z0-9:_-]`. Preparation has no broadcast side effect. If authorization is unavailable, leave the work pending. |
| `submit(binding, transaction, observation, signal)` | Resolve the original reference, verify the transaction ID and binding, and submit precisely those bytes. Enforce the agreed eligibility, ownership, witness and validity rules. Acknowledgement means submission only. Honor cancellation and treat ambiguous responses as uncertain. |
| `reconcile(binding, transaction, signal)` | Look up the exact transaction and intended token transition against the canonical chain. Echo the expected transaction ID even when reporting a competing redemption, and include the competing transaction's identity in its separate evidence. Return `safe_to_submit` only after establishing that identical bytes remain valid, eligible and safe to broadcast. A mempool or indexer miss alone is insufficient. Use terminal failure only when the chain and validity rules establish that the original attempt cannot succeed. |

The adapter must verify the configured network, successful execution and the exact on-chain effect for the ticket, event, tier and expected owner. It must attest that the inclusion block belongs to the canonical chain at the reported tip. The backend validates the echoed bindings, rejects observations older than 30 seconds or dated in the future, and rejects readings behind the reservation or last accepted point or contradicting their known block hashes. It rejects inclusion beyond the tip, enforces that expected redemption inclusion follows preparation's observation, and checks depth as tip height minus inclusion height plus one. The inclusion block counts as one confirmation. Select confirmation depth and the rollback policy together for the deployed testnet. Confirmed results remain stable in this milestone. A rollback deeper than the chosen confirmation depth needs an operational response and is outside the automatic worker lifecycle. [Cardano consensus](https://docs.cardano.org/about-cardano/learn/consensus-explained)

The attendee's gate QR uses an Ed25519 message signature. The current Aiken `Redeem` branch accepts the organizer's or platform relayer's transaction witness and updates the active reference datum to `Redeemed`. The CIP-68 user NFT remains in circulation. A direct wallet-to-wallet transfer can race the backend's ownership check because redemption does not atomically require the current user NFT. Agree with the Cardano teammate on this limitation before enabling admission. Any stronger ownership rule requires a coordinated validator and policy migration. [CIP-30 wallet API](https://cips.cardano.org/cip/CIP-0030) · [Portkey validator](../contracts/cardano/validators/portkey_ticket.ak)

## Persistence and recovery

The worker claims due work in a short SQLite write transaction. A random per-claim lease token and 30-second expiry fence subsequent writes. Provider calls happen outside SQLite transactions and each has a three-second timeout and abort signal. An adapter can receive a timeout after accepting the exact transaction. The worker records possible submission before calling it, keeps one stable attempt and one durable transaction ID per reservation, and ignores results from expired or superseded leases. Adapter storage must keep references resolvable across process restarts and worker instances. SQLite stores the opaque reference and public transaction identity. Adapter errors and signed transaction bytes stay out of backend logs and status responses. [SQLite transactions](https://sqlite.org/lang_transaction.html)

On restart or lease expiry, any persisted preparation reconciles before another submission is considered. A provider-certified rebroadcast uses the same reference and transaction ID. The worker rechecks the admission window and transaction validity before every broadcast. It can still reconcile existing attempts after the admission window, login, gate session or QR expires. Missing or uncertain outcomes retry after 30 seconds. Submitted or insufficiently confirmed attempts are polled after five seconds. A terminal failure or external conflict preserves the gate reservation and duplicate protection. Transaction expiry, outages and absent observations never trigger an automatic replacement. Preserve the SQLite file and the adapter's durable transaction store together.

## Cardano teammate checklist

1. Confirm the testnet Shelley genesis hash and network magic.
2. Supply the deployed minting policy ID and validator identifiers and addresses.
3. Specify the CIP-68 admission user-token mapping, including which asset bytes identify a ticket and how event and tier bindings are verified. [CIP-68](https://cips.cardano.org/cip/CIP-0068)
4. Verify the hosted Blockfrost ownership adapter against funded Preprod tickets for the exact user and reference asset names, canonical point and prior redemption.
5. Specify the deployed redemption authorization mechanism, required witnesses, and who or what supplies them.
6. Show how the validator or policy enforces single use even when multiple parties submit independently.
7. Specify ownership-transfer, resale-lock and cancellation constraints while admission is active.
8. Connect exact transaction construction, recoverable storage, submission, validity and reconciliation to the B7.2c lifecycle. Share the Cardano relayer queue with registry creation and keep the production worker off until the funded end-to-end gate flow passes.
9. Agree on canonical block evidence, depth, safe rebroadcast and how to respond to a rollback after confirmation.
