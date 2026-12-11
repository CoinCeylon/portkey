# B5.2 purchase authorization relay

The relay is an operator-only module in the existing backend package. Its CLI accepts a Midnight permit ID. The route and signing key come from operator configuration, and the signed ticket fields come from the finalized Midnight state. The [B5.3 authenticated purchase API](purchase-api.md) uses this same relay for registered event tiers.

On each request the relay checks the configured local chain name and genesis hash, then obtains a finalized height and canonical hash from the node. The SDK's indexer query must match the node's canonical block at the chosen height. The relay reads the configured B5.1 contract at that exact block hash and checks the protocol, permit map key, event, eligible tier, buyer hash and single-ticket quantity. A permit missing in the finalized snapshot is unavailable even if the indexer has already seen it on a later block.

For managed events the registration operator pins the source, destination and relay public key before purchases are enabled. The relay verifies that pin and stores the signed authorization under `(sourceGenesisHash, sourceContractAddress, permitId)`. A later request for the same event cannot switch to another source or destination, even with a different tier or permit. Every process issuing for those events must use the same persistent SQLite database and trusted route configuration. A retry rechecks finality and returns the stored signature, expiry and original verification block. A node or indexer error, conflicting route, tampered row, missing permit or expired authorization fails closed.

The relay trusts the configured node and indexer for canonical state. The node independently anchors finality and the block hash. The indexer supplies historical contract state and must be trusted to serve the state associated with that hash. Operate the node and indexer under trusted control, preserve the relay database and review contract maintenance changes. Cardano trusts the relay to attest to Midnight state. It verifies the relay signature and independently enforces its own minting and replay rules.

## Operator setup

Use a separately provisioned, owner-only Ed25519 PKCS#8 PEM key. The relay reads the file directly, stores its public key and signatures in SQLite, and emits only public fields. A local operator can create a fresh dev key as follows.

```bash
umask 077
relay_dir=$(mktemp -d)
openssl genpkey -algorithm Ed25519 -out "$relay_dir/relay.pem"
export PORTKEY_RELAY_SIGNING_KEY_FILE="$relay_dir/relay.pem"
export PORTKEY_RELAY_DB_PATH="$relay_dir/relay.sqlite"
```

For durable use, replace the temporary paths with stable, private operator paths and back up the database. Managed Express and the operator CLI share `DATABASE_PATH` and load `apps/backend/.env` by default. Its settings are separate from the live backend's student-issuer and SMTP settings. Use an explicit persistent SQLite path. Migration 004 creates the relay tables.

| Setting | Value |
| --- | --- |
| `PORTKEY_RELAY_SOURCE_NETWORK` | Explicit local chain name `undeployed1` |
| `PORTKEY_RELAY_SOURCE_GENESIS_HASH` | 64 lowercase hex characters from the Midnight node |
| `PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS` | 64 lowercase hex characters for the approved B5.1 contract |
| `PORTKEY_RELAY_EVENT_IDS` | Allowlist for the standalone fixture regression only |
| `PORTKEY_RELAY_DESTINATION_GENESIS_HASH` | 64 lowercase hex characters for the intended Cardano test network's Shelley genesis hash |
| `PORTKEY_RELAY_DESTINATION_POLICY_ID` | 56 lowercase hex characters for the intended Cardano minting policy |
| `PORTKEY_RELAY_SIGNING_KEY_FILE` | Owner-only Ed25519 PKCS#8 PEM file |
| `DATABASE_PATH` | Shared persistent application SQLite file for managed purchases |
| `PORTKEY_RELAY_DB_PATH` | Isolated SQLite file for the standalone fixture regression only |
| `PORTKEY_RELAY_TTL_MS` | Optional positive duration in milliseconds, default 900000 |
| `PORTKEY_MIDNIGHT_NODE_PORT`, `PORTKEY_MIDNIGHT_INDEXER_PORT` | Existing loopback ports, default 19944 and 18088 |

Use actual test-network values supplied by the Cardano developer when they are available. The two destination values in the fixture are placeholders for signature checks. The relay currently reads the local Midnight devnet and requires generated B5.1 bindings.

```bash
npm --prefix contracts/midnight run compile:credentials
npm --prefix apps/backend run relay -- public-key
npm --prefix apps/backend run relay -- authorize "$permit_id"
npm --prefix apps/backend run test:relay:devnet
```

The standalone regression command `authorize-fixture` accepts the published test destination only. Its integration uses the existing B5.1 permit and disposable key and SQLite files. Managed `authorize` uses the same event pins and database as HTTP. See [managed deployment and key settings](purchase-api.md#configuration-and-cardano-teammate-inputs). A valid response includes the signed fields, raw verification key, raw signature and finalized observation. Treat the verification key and finalized observation in the envelope as unsigned metadata. The configured trusted key and expected context govern verification.

## Cardano verifier

The [B5.1 field offsets and encoding](purchase-permits.md#cardano-handoff) apply unchanged. Feed the exact 258 bytes, including the 32-byte padded domain, into the Cardano Ed25519 builtin. The relay uses pure Ed25519 with no external prehash or context. The public key is 32 raw bytes in RFC 8032 format and the signature is 64 raw bytes. Hex and the decimal-string expiry are JSON representations. The validator takes decoded bytes and must use its own configured relay verification key. [Aiken Ed25519 builtin](https://aiken-lang.github.io/prelude/aiken/builtin.html) · [Plutus Core verification interface](https://plutus.cardano.intersectmbo.org/resources/plutus-core-spec.pdf#page=37)

Pin the expected Midnight contract and genesis and the Cardano genesis and minting policy for each event. Check the event and tier against the minted asset, require one ticket, require the buyer payment key as a transaction signer, and check the ticket's ownership output carries that payment credential. Preserve the verified field bindings when converting the authorization to a redeemer.

Use `(sourceGenesisHash, sourceContractAddress, permitId)` as the replay identity and atomically consume it with a successful mint. The relay database only deduplicates signatures and preserves route bindings. It cannot establish Cardano consumption. Use a finite transaction validity upper bound at or before the signed exclusive Unix-millisecond expiry. A failed mint before expiry can retry with the same authorization and replay identity. B5.2 declines renewals after expiry because Cardano consumption checks are pending. A future renewal must check authoritative Cardano state and preserve the permit, event, tier, buyer, quantity and destination. Plan key rotation with the Cardano policy owner before rotating keys for an event.

The [signed test vector](../tests/purchase-authorization-v1.fixture.json) signs the unchanged `relaySigningMessageHex` in the [B5.1 fixture](../tests/purchase-permit-v1.fixture.json). Its deterministic test-only key derives from a public text label. The fixture publishes the expected raw verification key and signature for byte-for-byte use by the validator developer. Generate a separate key for each trusted deployment.

## December 11, 2026 local verification

- Backend tests passed 36 cases, including the 27 existing regression cases. All 23 Compact credential and permit tests, the counter test and strict TypeScript checks passed.
- Both B5.2 integration tests passed. The reader verified the existing block-9054 B5.1 permit at canonical block 9742, hash `c82c86b1e5e2a2270f0073634b31dfce043d229f4880c673c54c6e96419f199b`. The operator CLI signed it using a separate verified snapshot at block 9748. Concurrent and restarted invocations returned the same envelope and one SQLite authorization row.
- Independent Web Crypto verification accepted the 258 signed bytes and rejected the buyer field after a one-byte change. A simulated finality cap at the real pre-claim block, a conflicting block hash, a node outage, an unknown permit and wrong source identities each produced no authorization. Python independently encoded and verified the live envelope and verified the deterministic fixture.
- This evidence covers reading finalized Midnight state and verifying the relay signature with a synthetic Cardano route. The run submitted no chain transactions.
- After starting the original stopped containers, the B4 deployment still showed one registered credential and one consumed nullifier at finalized block 9758. Both original proof servers responded with version 9.0.2.

The public envelope from the successful run used an ephemeral test key and a synthetic destination.

```json
{
  "authorization": {
    "sourceGenesisHash": "9bfc84eb42031c2406bb0eda8d3a397a4f81744b7124337a267205784b45cd9c",
    "sourceContractAddress": "8188a23a5c9193bb0acd6457d45b15c831e75b1f12d2590674375739aa182b0d",
    "permitId": "6fb612137a29955f02bff1f6241434f9d98c1526923b724626c29f501dfecd91",
    "protocolVersion": 1,
    "eventId": "0262276f-e738-4d29-80d8-7fb984d7fea0",
    "tierId": "df96be6f-59bb-40e9-921e-8e4ed62b9b6c",
    "buyerPaymentKeyHash": "11111111111111111111111111111111111111111111111111111111",
    "quantity": 1,
    "destinationGenesisHash": "909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaf",
    "destinationPolicyId": "b0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacb",
    "expiresAtUnixMs": "1797001877834"
  },
  "signature": "5b69aee013c74aae4af1212d76885e994a62575fe422e6888248af38b6354f9df5c6ad527bb720bf9cbed97d25f1058468ae234d5dced48e176338f53cb8030d",
  "verificationKey": "da9be413d8f855741d585a96f3451cb0e92eebd2285c32ac37319e0c1d9eef34",
  "finalizedBlock": {
    "height": 9748,
    "hash": "92b2dde40300e5dc57c1bd6a37465d1bf7fb8d44cbe021c9341ab6e50d2be30d"
  }
}
```

