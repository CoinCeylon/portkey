# Cardano wallet verification

`verifyCardanoWalletSignature` in [wallet-signature.ts](../apps/backend/src/wallet-signature.ts) is a synchronous, stateless verifier for CIP-30 `signData()`. It uses CIP-8 COSE framing. The purchase relay continues to use raw Ed25519 over its separate 258-byte authorization message. [CIP-8](https://cips.cardano.org/cip/CIP-0008) · [CIP-30](https://cips.cardano.org/cip/CIP-0030) · [Relay wire format](purchase-permits.md#cardano-handoff)

## Inputs and result

| Input | Meaning |
| --- | --- |
| `addressHex` | Expected Cardano payment address as canonical lowercase raw hex, without a prefix |
| `expectedPayload` | Exact server-generated message bytes as a `Uint8Array` |
| `expectedPaymentKeyHash` | Optional trusted 28-byte payment verification key hash as lowercase hex |
| `signature` | Hex-encoded COSE_Sign1 |
| `key` | Hex-encoded COSE_Key |

Success returns `{ paymentKeyHash }` with the validated hash in lowercase hex. Any decoding, structural, binding or cryptographic failure returns `null`. The verifier receives public bytes and produces a result scoped to that message. The [shared signature type](../packages/shared-types/wallet-signature.ts) describes the wallet response.

## Supported Cardano addresses

The [address parser](../apps/backend/src/cardano-address.ts) reads the high nibble as the Shelley address type and requires the low nibble to be `0` for testnet. All supported forms put the 28-byte payment key hash immediately after the header. The parser requires the full length. [CIP-19 address layout](https://cips.cardano.org/cip/CIP-0019#binary-format)

| Type | Total bytes | Payment part | Delegation part |
| --- | ---: | --- | --- |
| 0 | 57 | Key hash | Stake key hash |
| 2 | 57 | Key hash | Stake script hash |
| 6 | 29 | Key hash | None |

Mainnet and reserved network tags, reward addresses, script payment credentials, pointer addresses and Byron addresses return `null`. The testnet tag is shared by Preview, Preprod and other testnets. Portkey challenges bind the configured Cardano destination identity separately.

## Verification profile

- Accept an untagged COSE_Sign1 array or one outer tag 18, and an untagged COSE_Key map. Wallet envelope hex is case-insensitive. COSE fields must use their native CBOR types.
- Require protected `alg: -8` and the protected `address` byte string. The entire signed address must match the expected address. Require `hashed: false` in the unprotected map and an attached byte-string payload identical to the server's expected bytes.
- Require COSE_Key `kty: 1`, `alg: -8`, `crv: 6`, and the raw 32-byte `x` verification key. If the wallet supplies `kid`, require equal byte strings in the signature and key. The signature's `kid` may be protected or unprotected. The optional key operation list may contain only `verify` (2).
- Reject extra headers, critical extensions, overlapping header buckets, duplicate labels, nonpreferred encodings, indefinite-length items, trailing data, malformed CBOR and unexpected tags or types. The verifier preserves the wallet's original protected header bytes and accepts either map order.
- Reconstruct `["Signature1", protectedBytes, emptyByteString, payload]` and verify exactly 64 signature bytes with strict Ed25519. The public key must be a valid prime-order key. Hash its **raw 32 bytes** with Blake2b configured for a **28-byte digest**. The result must equal the payment credential embedded in the address and the trusted expected hash when supplied. [CIP-8 payload encoding](https://cips.cardano.org/cip/CIP-0008#payload-encoding) · [CIP-30 signData](https://cips.cardano.org/cip/CIP-0030#apisigndataaddr-address-payload-bytes-promisedatasignature) · [RFC 9052 Sig_structure](https://www.rfc-editor.org/rfc/rfc9052.html#section-4.4)

The verifier caps expected payloads at 4,096 bytes, COSE_Sign1 at 5,120 bytes, and COSE_Key and protected header bytes at 512 bytes each. It checks outer hex sizes before converting or decoding them and limits CBOR nesting to eight levels. The strict header and encoding profile may reject wallet extensions, and a hardware wallet that returns a payload hash is outside the supported profile.

## Dependencies and fixtures

- `cbor2@2.4.2` provides bounded, duplicate-aware CBOR decoding and constructs the Sig_structure.
- `@noble/curves@2.5.0` provides strict Ed25519 and public-key validation. A local probe found that the installed Node crypto verifier accepted an identity-point public key. The wallet verifier rejects that key.
- `@noble/hashes@2.5.0` provides variable-output Blake2b. The 28-byte output length is a Blake2b parameter. Its value differs from the first 28 bytes of a Blake2b-512 digest.

All three dependencies are pinned and were tested on Node.js 22.23.5. [cbor2 decoder options](https://hildjj.github.io/cbor2/interfaces/index.DecodeOptions.html) · [Noble Ed25519 verification](https://github.com/paulmillr/noble-curves#ed25519-ed448) · [Noble hashes](https://github.com/paulmillr/noble-hashes)

The [public fixture](../tests/cardano-wallet-signature.fixture.json) holds an untagged enterprise signature and a tagged base-address signature with a matching key ID. The base vector deliberately uses a different protected map order. Python `cbor2`, PyNaCl backed by libsodium, and `hashlib.blake2b(digest_size=28)` generated and verified both vectors independently of the backend. The deterministic test-only key was derived from SHA-256 of the ASCII label `Portkey B7.1a public CIP-30 fixture`. Only public data is stored in the fixture. These vectors establish format interoperability. Lace and Eternl signatures still need live wallet testing.

```bash
node apps/backend/test/wallet-signature.test.ts
npm --prefix apps/backend test
npm --prefix apps/backend run typecheck
npm --prefix apps/backend run typecheck:students:devnet
```

## Server-issued wallet challenges

The [wallet challenge module](../apps/backend/src/wallet-challenges.ts) stores the exact UTF-8 JSON bytes as a SQLite BLOB. The version 1 envelope contains the domain `portkey:wallet-challenge`, version, operation purpose, 32-byte random nonce, creation and expiry in Unix milliseconds, wallet address, payment key hash, destination genesis, and an operation context with lexicographically sorted field names. The nonce also serves as the challenge ID. The purchase context contains the finalized permit ID, version, source genesis and contract, event, tier, quantity, destination policy and pinned relay verification key. Payloads are longer than a 28-byte CIP-8 payload digest.

Each nonce is associated in SQLite with the originating session hash. The server verifies the session's account and current validity at issuance, verification and consumption. Payloads contain public purchase bindings and omit institutional email, session tokens and authentication keys. The five-minute challenge expires at its recorded Unix millisecond timestamp and can succeed once. The purchase transaction rechecks the current binding and marks the nonce consumed while saving or returning the authorization. Verification does not permanently link a wallet to a user account.

Gate sessions reuse the same challenge table and versioned byte encoding under the distinct `gate-session-activate` purpose. Their operation context binds the exact Cardano admission asset, event and tier, temporary Ed25519 public key, and ownership observation. The wallet proof is checked again against a fresh ticket ownership read at activation. See the [gate-session lifecycle and handoff](gate-sessions.md).

## Frontend handoff

Use the same authenticated session and CSRF configuration for both POSTs. With the finalized permit, post `{ permitId, addressHex }` to the [purchase challenge endpoint](purchase-api.md#student-purchase-sequence), then sign the exact response bytes.

```ts
const { challengeId, addressHex, payloadHex } = serverChallenge;
const { signature, key } = await walletApi.signData(addressHex, payloadHex);
const submission = { permitId, challengeId, signature, key };
```

POST the submission to the purchase authorization endpoint and hand the signed relay envelope to the transaction builder. Use GET by permit ID after a lost response. The challenge proves payment key control for this operation. Ticket NFT ownership requires a separate Cardano ownership provider. The [gate session API](gate-sessions.md) uses the same signing call with a separate challenge and a client-held temporary key.
