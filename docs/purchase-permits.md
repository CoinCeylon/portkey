# Purchase permits v1

A Midnight permit authorizes one student ticket for a specific event, tier and Cardano payment verification key hash. The student sends their public permit locator to the relay once it appears in finalized state. The relay needs the Midnight genesis hash, contract address and permit ID. It can read the permit independently without access to the credential secret.

## Midnight ABI

| Circuit | Inputs | Effect |
| --- | --- | --- |
| Constructor | Private issuer secret, 32 bytes | Seals the issuer commitment and permit protocol version |
| `registerCredential` | Commitment, 32 bytes | Issuer appends a unique credential |
| `registerEvent` | Event ID, `Uint<128>` | Issuer inserts a unique non-nil event |
| `registerTier` | Event ID and tier ID, both `Uint<128>`, and a Boolean student eligibility flag | Issuer adds an immutable tier to an existing event |
| `claimPurchasePermit` | Event ID, tier ID and buyer payment key hash, `Bytes<28>` | Proves credential membership, consumes the event nullifier and inserts a permit atomically |

Existing credential, event and nullifier ledger fields retain their layout. The contract adds `ticketTiers: Map<TierKey, Boolean>`, keyed by `{eventId, tierId}`, `purchasePermits: Map<Bytes<32>, PurchasePermit>` and a sealed `permitProtocolVersion: Uint<8>` set to 1. The permit map exposes the protocol version, permit ID, event ID, tier ID, buyer key hash and quantity. Readers attach the source genesis hash from the trusted node and contract address from the lookup. The new deployment's only claim circuit is `claimPurchasePermit`.

Both IDs use the backend's non-nil lowercase UUID spelling, with hyphens and no braces. Read the sixteen UUID bytes in display order as an unsigned big-endian integer when passing them to Compact. The buyer is exactly 28 raw bytes, represented as 56 lowercase hex characters in JSON and the CLI. Pass the payment verification key hash from a key credential, without any Cardano address header, stake key, or Bech32 encoding. The Midnight claim binds the hash supplied by the student. Cardano requires the corresponding buyer signature and checks that the minted ticket's ownership output uses that payment credential.

The B4 event nullifier remains `persistentHash` over the 32-byte zero-padded ASCII domain `portkey:nullifier:v1`, 32-byte contract address, `Uint<128>` event ID and 32-byte secret. The permit ID uses Compact's typed `persistentHash` with these fields in order.

| Permit ID preimage field | Encoding | Bytes |
| --- | --- | --- |
| Domain | ASCII `portkey:purchase-permit:v1`, right-padded with zero bytes | 32 |
| Contract address | Raw address from Midnight `kernel.self().bytes` | 32 |
| Event ID | Compact `Uint<128>`, little-endian | 16 |
| Tier ID | Compact `Uint<128>`, little-endian | 16 |
| Buyer payment key hash | Raw bytes | 28 |
| Event nullifier | Raw hash bytes | 32 |

For these field types the 156-byte concatenation hashes to the same 32-byte SHA-256 digest as the generated circuit. The permit quantity is fixed by version 1. Changing the buyer or tier changes the permit ID while leaving the credential's event nullifier unchanged. The global lookup and replay identity is `(sourceGenesisHash, sourceContractAddress, permitId)`. The genesis hash is supplied by the source chain context. The on-chain permit has no expiry.

The student keeps the original event, tier and buyer values for recovery. `locatePurchasePermit` derives the same permit ID locally. After an ambiguous submission, run the `locate` command below with exactly the same inputs. A missing permit means it was absent at the reported finalized snapshot. Allow for indexer lag and wait for the original transaction to settle or expire before retrying with the same inputs and a fresh path. The local client sets a 900-second transaction TTL. If another binding consumed the nullifier, recover using that winning request's inputs. For a relay lookup, use `readFinalizedPurchasePermit` with a trusted node/indexer and an allowlisted source genesis and B5.1 contract address. The reader checks the indexer's block hash against the node's finalized chain and reads state by that block hash.

## Cardano handoff

B5.2 uses a trusted relay signature attesting to finalized Midnight permit fields. Cardano will trust that relay's authorized verification key for the Midnight attestation. The Cardano policy independently checks the signature, configured source identity, destination route, buyer signer, event and tier associated with the minted asset, exact mint quantity, expiry, and on-chain replay state. Cardano does not verify the Midnight proof.

The v1 signing message is a fixed **258 bytes**, with these fields in order and no length prefixes or separators. Hex strings are decoded to raw bytes. UUIDs here use display byte order, so a UUID has one Cardano wire encoding independently of Compact's little-endian integer hash layout.

| Offset | Field | Type and length |
| ---: | --- | --- |
| 0 | Domain | ASCII `portkey:cardano-purchase:v1`, right-padded with zeros to 32 bytes |
| 32 | `protocolVersion` | Unsigned byte, always 1 |
| 33 | `sourceGenesisHash` | Midnight genesis block hash, 32 bytes |
| 65 | `sourceContractAddress` | Raw Midnight contract address, 32 bytes |
| 97 | `permitId` | Raw permit ID, 32 bytes |
| 129 | `eventId` | 16 UUID bytes in display order |
| 145 | `tierId` | 16 UUID bytes in display order |
| 161 | `buyerPaymentKeyHash` | Raw Cardano payment verification key hash, 28 bytes |
| 189 | `quantity` | Unsigned byte, always 1 |
| 190 | `destinationGenesisHash` | Configured Cardano Shelley genesis hash, 32 bytes |
| 222 | `destinationPolicyId` | Raw Cardano minting policy ID, 28 bytes |
| 250 | `expiresAtUnixMs` | Unsigned 64-bit big-endian Unix milliseconds, exclusive |

Represent `expiresAtUnixMs` as a decimal string in JSON and as a bigint in the TypeScript encoder.

The Cardano network identifier is the Blake2b-256 of the raw Shelley genesis file, as used in node configuration. For Preprod it is `162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86`. [Official Preprod configuration](https://book.world.dev.cardano.org/environments/preprod/config.json) · [Cardano API genesis hash definition](https://cardano-api.cardano.intersectmbo.org/cardano-rpc/Cardano-Rpc-Server-NodeKernelAccess.html)

The relay must derive the destination genesis hash and policy from a trusted, stable event/tier route. Use one authorized destination for the life of each permit. Two policies or networks cannot share consumption state, so the relay must never reauthorize a permit for a different route. The Cardano validator must match the signed destination genesis hash to its deployment configuration and the signed policy ID to the minting policy it is validating. The B5.2 relay uses raw Ed25519 over the entire message. The [relay handoff](purchase-relay.md#cardano-verifier) specifies the key and signature format and the signed test vector.

Require a finite transaction validity upper bound at or before the exclusive expiry, interpreted using Cardano's validity interval semantics. Consume the permit identity in Cardano state atomically with a successful mint. The replay key must stay the same when a signature or expiry changes. A rejected or expired mint leaves the permit spendable if it has never been consumed. The relay can reissue authorization with a later expiry for the same purchase and route after checking authoritative Cardano state. A relay database can track retries, but Cardano's on-chain check must reject concurrent and repeated consumption.

The [synthetic test vector](../tests/purchase-permit-v1.fixture.json) gives the permit preimage, ID `0caae3833a8d2439e0506b767fbc2a0947e024d16f8e9b586da442774f0d6187`, and complete expected signing message. Its chain identities, buyer and policy are placeholders. The versioned types and encoder are in [shared types](../packages/shared-types/purchase-permit.ts) and the [SDK](../packages/sdk/purchase-permit.ts).

## Local migration and recovery

1. Compile with `npm --prefix contracts/midnight run compile:credentials` using Compact 0.37.0. Keep the generated assets out of Git.
2. Run `npm --prefix apps/backend run test:students:devnet` with the official local wallet fixture and the separate student proof endpoint `http://127.0.0.1:16300`. This uses a fresh contract and disposable backend database. For manual provisioning supply the persisted event and eligible tier UUIDs to `npm run student:provision:devnet -- <event-uuid> <tier-uuid>` from `apps/backend`.
3. Keep the existing DB on the B4 address until explicit cutover. Any B4 event-only claim tooling requires its original source and artifacts from the pre-B5.1 revision. Provision B5.1 separately and point only an isolated test backend at it. The backend pins the credential DB to its deployment. Production-style cutover requires a credential re-enrollment or import plan and an event cutover plan. B4 claims carry no B5.1 permit and event nullifiers are deployment-specific, so route each sale through a single deployment.
4. From `apps/backend`, run `npm run student:client -- generate <private-file>`, register its public commitment through the isolated backend, and call `npm run student:client -- claim <private-file> <b51-address> <event-uuid> <tier-uuid> <buyer-hash>`. Set `PORTKEY_STUDENT_PROOF_SERVER_URL` to the dedicated loopback endpoint. Use the same arguments with `locate` instead of `claim` for recovery. A public permit locator can be shared without the secret file. The claim command returns a receipt, and `locate` checks finalized state.

The issuer remains responsible for one credential per eligible person and tier configuration. Protect the separate Ledger 9 contract maintenance authority and review verifier-key changes on deployments trusted by the relay. Credentials and event tiers have no revocation path in this version. The depth-10 tree has 1,024 leaves. A credential registration between proof construction and submission can invalidate the Merkle root. Use fresh state for retries. Student secrets and membership paths stay outside Express and go only to the trusted local student prover. Public buyer key reuse, fee-payer metadata and timing can link activity across events even though event nullifiers are distinct. The v1 relay route, signature and Cardano replay checks are B5.2 handoff requirements.

## December 11, 2026 local Ledger 9 evidence

- Local execution passed 23 Compact credential and permit tests plus the counter test. Strict TypeScript checks passed for the Compact and backend packages and the devnet scripts. The backend regression suite passed all 27 tests.
- Connectivity checks returned version 9.0.2 from the issuer prover at `127.0.0.1:6300` and the separate student prover at `127.0.0.1:16300`.
- The integration issued the credential through a disposable Express and SQLite instance. A separate student process generated the claim proof with its own prover. The local Ledger 9 node accepted the proof and the transaction reported `SucceedEntirely`.
- Independent reads against the canonical finalized node hash at block 9054 (`7eefe5ff30f0d6e21fb6ad8c0e5f32963a736bb7105e758b308ad7994d8c64ab`) confirmed the permit and its one consumed nullifier. The student recovered the permit with `locate`. A second claim with a changed buyer was rejected by the client using the consumed on-chain nullifier.
- The contract integration suite also passed on a separate synthetic deployment. Two different credentials claimed the same event, and two concurrent attempts for a second event yielded one permit at block 9106. The on-chain race shared a fee wallet. A Ledger 9 VM replay test isolated the nullifier check by verifying two prepared transcripts in both possible orders.
- A read-only check confirmed the B4 deployment still had one credential and one consumed nullifier at finalized block 9048. Its on-chain credential and event registration verifier keys matched the regenerated keys byte for byte.

B5.1 contract address `8188a23a5c9193bb0acd6457d45b15c831e75b1f12d2590674375739aa182b0d`.

| Operation | Block | Transaction ID | Transaction hash |
| --- | ---: | --- | --- |
| deployment | 9021 | `00ab1d20b89e0339b55d96b7af402109200c9ed23f7c754b5cfceb97ba59f35768` | `5d6a45ff508e2eb3c1ab569e96cb2f6681ea778a96442a8fe5ba7f6b29a26c32` |
| event | 9025 | `0035e3e4c37ae3784114e67de3680e94f637312ae2a9ba676bf8b75b491720cacf` | `dd3d6d32448d924cafd2b36175610144e39210ea7fe2aaacc411cc5fa08220d0` |
| tier | 9029 | `00f3e0a5e21c4194d2cd3158399b8a265048b452f900960b4af14ed609b8321f30` | `ee9ccc28ef58f6321cdc182163df91ef32e46cb2d9ca769f8ee0e882362e9151` |
| credential | 9039 | `003a49d368a782274a32ac5ec236a5f6df8717aa5c83a3d4b465cd27abb6c46403` | `09d19f73503364e69a2c97154d2b69c54b68bbf3b80bc990813779f167335cb7` |
| student claim | 9054 | `0088fce9d4197884fe43553ad6afc31fe40767aecca8447b793c7abfdd81997795` | `42680bfb09fcee106f1f18b2c756f41ef062f08c6f324877351c4af54bf75882` |

Finalized public permit

```json
{
  "sourceGenesisHash": "9bfc84eb42031c2406bb0eda8d3a397a4f81744b7124337a267205784b45cd9c",
  "sourceContractAddress": "8188a23a5c9193bb0acd6457d45b15c831e75b1f12d2590674375739aa182b0d",
  "permitId": "6fb612137a29955f02bff1f6241434f9d98c1526923b724626c29f501dfecd91",
  "protocolVersion": 1,
  "quantity": 1,
  "eventId": "0262276f-e738-4d29-80d8-7fb984d7fea0",
  "tierId": "df96be6f-59bb-40e9-921e-8e4ed62b9b6c",
  "buyerPaymentKeyHash": "11111111111111111111111111111111111111111111111111111111"
}
```

