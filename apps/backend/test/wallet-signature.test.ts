import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { blake2b } from '@noble/hashes/blake2.js';
import { decode, encode, encodedNumber, Tag } from 'cbor2';
import fixture from '../../../tests/cardano-wallet-signature.fixture.json' with { type: 'json' };
import { parseCardanoPaymentAddress } from '../src/cardano-address.ts';
import { verifyCardanoWalletSignature, type WalletSignatureInput } from '../src/wallet-signature.ts';

const hex = (value: Uint8Array) => Buffer.from(value).toString('hex');
const bytes = (value: string) => Uint8Array.from(Buffer.from(value, 'hex'));
const challenge = bytes(fixture.payloadHex);
const fixed: WalletSignatureInput = {
  addressHex: fixture.cases.enterprise.addressHex,
  expectedPayload: challenge,
  signature: fixture.cases.enterprise.signature,
  key: fixture.cases.enterprise.key,
};
const paymentHash = fixture.cases.enterprise.expected.paymentKeyHash;
const testKey = generateKeyPairSync('ed25519');
const keyBytes = Uint8Array.from(Buffer.from(testKey.publicKey.export({ format: 'jwk' }).x!, 'base64url'));
const ephemeralHash = hex(blake2b(keyBytes, { dkLen: 28 }));
const ephemeralAddress = `60${ephemeralHash}`;

type CoseMap = Map<number | string, unknown>;

function protectedHeaders(addressHex = ephemeralAddress): CoseMap {
  return new Map<number | string, unknown>([[1, -8], ['address', bytes(addressHex)]]);
}

function keyHeaders(publicKey = keyBytes): CoseMap {
  return new Map<number, unknown>([[1, 1], [3, -8], [-1, 6], [-2, publicKey]]);
}

function unhashedHeaders(): CoseMap {
  return new Map([['hashed', false]]);
}

function signedInput({
  addressHex = ephemeralAddress,
  headers = encode(protectedHeaders(addressHex)),
  unprotected = unhashedHeaders(),
  key = encode(keyHeaders()),
  payload = challenge as Uint8Array | null,
  aad = new Uint8Array(0),
  signatureBytes,
}: {
  addressHex?: string;
  headers?: Uint8Array;
  unprotected?: CoseMap | Uint8Array;
  key?: Uint8Array;
  payload?: Uint8Array | null;
  aad?: Uint8Array;
  signatureBytes?: Uint8Array;
} = {}): WalletSignatureInput {
  const signerBody = encode(['Signature1', headers, aad, payload ?? challenge]);
  const raw = signatureBytes ?? Uint8Array.from(sign(null, signerBody, testKey.privateKey));
  // The Uint8Array override is an already-encoded unprotected map used for parser tests.
  const encodedSign1 = unprotected instanceof Uint8Array
    ? Buffer.concat([Buffer.from([0x84]), encode(headers), unprotected, encode(payload), encode(raw)])
    : encode([headers, unprotected, payload, raw]);
  return { addressHex, expectedPayload: challenge, signature: hex(encodedSign1), key: hex(key) };
}

function duplicateMap(map: CoseMap, label: number | string, value: unknown) {
  const encoded = encode(map);
  return Buffer.concat([Buffer.from([encoded[0] + 1]), encoded.subarray(1), encode(label), encode(value)]);
}

function rejected(input: WalletSignatureInput) {
  assert.equal(verifyCardanoWalletSignature(input), null);
}

test('independent CIP-30 fixtures verify with exact signed protected bytes and expected payment hash', () => {
  for (const [kind, sample] of Object.entries(fixture.cases)) {
    const signed = decode(bytes(sample.signature), { ignoreGlobalTags: true });
    const sign1 = signed instanceof Tag ? signed.contents : signed;
    assert.ok(Array.isArray(sign1));
    assert.equal(hex(sign1[0]), sample.protectedHex);
    assert.equal(hex(decode<CoseMap>(bytes(sample.key), { preferMap: true }).get(-2) as Uint8Array), fixture.verificationKeyHex);
    assert.deepEqual(parseCardanoPaymentAddress(sample.addressHex), { kind, paymentKeyHash: sample.expected.paymentKeyHash });
    assert.deepEqual(verifyCardanoWalletSignature({
      ...sample, expectedPayload: challenge, expectedPaymentKeyHash: sample.expected.paymentKeyHash,
    }), sample.expected);
  }
  assert.equal(hex(blake2b(bytes(fixture.verificationKeyHex), { dkLen: 28 })), paymentHash);
  assert.notEqual(hex(blake2b(bytes(fixture.verificationKeyHex)).subarray(0, 28)), paymentHash);
});

test('supports payment-key base addresses with script staking credentials and matching unprotected kid', () => {
  const addressHex = `20${ephemeralHash}${'33'.repeat(28)}`;
  const kid = bytes('a801');
  const input = signedInput({
    addressHex,
    unprotected: unhashedHeaders().set(4, kid),
    key: encode(keyHeaders().set(2, kid).set(4, [2])),
  });
  assert.deepEqual(parseCardanoPaymentAddress(addressHex), { kind: 'base', paymentKeyHash: ephemeralHash });
  assert.deepEqual(verifyCardanoWalletSignature(input), { paymentKeyHash: ephemeralHash });
  assert.deepEqual(verifyCardanoWalletSignature({
    ...input, signature: input.signature.toUpperCase(), key: input.key.toUpperCase(),
  }), { paymentKeyHash: ephemeralHash });
});

test('rejects malformed raw addresses, wrong address lengths, and noncanonical hex', () => {
  for (const address of ['', '0x' + fixed.addressHex, fixed.addressHex.toUpperCase(), fixed.addressHex + '\n',
    '6g' + paymentHash, fixed.addressHex.slice(0, -1), fixed.addressHex.slice(0, -2),
    fixed.addressHex + '11', '00' + paymentHash, '60' + paymentHash + '11'.repeat(28)]) {
    assert.equal(parseCardanoPaymentAddress(address), null);
    rejected({ ...fixed, addressHex: address });
  }
});

test('rejects mainnet and reserved network tags and unsupported Cardano address types', () => {
  for (const header of ['61', '62', '70', 'e0', 'f0', '80', '90', '40', '50', '10', '30', '01', '02']) {
    const addressHex = header + paymentHash + (/^[013]/.test(header) ? '10'.repeat(28) : '');
    assert.equal(parseCardanoPaymentAddress(addressHex), null, header);
  }
  rejected(signedInput({ addressHex: `61${ephemeralHash}` }));
  rejected(signedInput({ addressHex: `70${ephemeralHash}` }));
  rejected(signedInput({ addressHex: `e0${ephemeralHash}` }));
});

test('does not accept a stake-key signature for a base address payment credential', () => {
  const baseAddress = `00${paymentHash}${ephemeralHash}`;
  assert.deepEqual(parseCardanoPaymentAddress(baseAddress), { kind: 'base', paymentKeyHash: paymentHash });
  rejected(signedInput({ addressHex: baseAddress }));
});

test('binds the exact application message and its trusted buyer payment key hash', () => {
  assert.deepEqual(verifyCardanoWalletSignature(fixed), { paymentKeyHash: paymentHash });
  const changed = Uint8Array.from(challenge);
  changed[0] ^= 1;
  rejected({ ...fixed, expectedPayload: changed });
  rejected(signedInput({ payload: changed }));
  rejected({ ...fixed, expectedPayload: challenge.subarray(0, -1) });
  rejected({ ...fixed, expectedPaymentKeyHash: 'aa'.repeat(28) });
  rejected({ ...fixed, expectedPaymentKeyHash: paymentHash.toUpperCase() });
});

test('compares the full signed address even when its payment hash is unchanged', () => {
  rejected({ ...fixed, addressHex: fixture.cases.base.addressHex });
  const base = fixture.cases.base;
  const lastByte = base.addressHex.endsWith('ff') ? '00' : 'ff';
  rejected({ ...base, expectedPayload: challenge, addressHex: base.addressHex.slice(0, -2) + lastByte });
});

test('rejects altered signatures, an incorrect public key and a valid signature for the wrong payment hash', () => {
  const [protectedBytes, unprotected, payload, originalSignature] = decode<[Uint8Array, unknown, Uint8Array, Uint8Array]>(
    bytes(fixed.signature),
  );
  const changedPayload = Uint8Array.from(payload);
  changedPayload[0] ^= 1;
  rejected({ ...fixed, expectedPayload: changedPayload, signature: hex(encode([protectedBytes, unprotected, changedPayload, originalSignature])) });
  originalSignature[0] ^= 1;
  rejected({ ...fixed, signature: hex(encode([protectedBytes, unprotected, payload, originalSignature])) });
  rejected({ ...fixed, key: hex(encode(keyHeaders())) });
  rejected(signedInput({ addressHex: fixed.addressHex }));
});

test('rejects a small-order public key even with consistently bound address and COSE fields', () => {
  const identity = bytes('01' + '00'.repeat(31));
  const identityHash = hex(blake2b(identity, { dkLen: 28 }));
  const trivialSignature = bytes('01' + '00'.repeat(63));
  rejected(signedInput({
    addressHex: `60${identityHash}`, key: encode(keyHeaders(identity)), signatureBytes: trivialSignature,
  }));
  const noncanonicalKey = new Uint8Array(32).fill(255);
  rejected(signedInput({
    addressHex: `60${hex(blake2b(noncanonicalKey, { dkLen: 28 }))}`, key: encode(keyHeaders(noncanonicalKey)),
  }));
});

test('rejects mismatched algorithms, curve, key type and key operation', () => {
  rejected(signedInput({ headers: encode(protectedHeaders().set(1, -7)) }));
  for (const [label, value] of [[1, 2], [3, -7], [-1, 4], [4, [1]], [4, [2, 2]]]) {
    rejected(signedInput({ key: encode(keyHeaders().set(label as number, value)) }));
  }
  rejected(signedInput({ key: encode(keyHeaders().set(-4, new Uint8Array(32))) }));
});

test('rejects hashed and detached messages, missing hash marker and nonempty external AAD', () => {
  rejected(signedInput({ unprotected: new Map([['hashed', true]]) }));
  const digest = blake2b(challenge, { dkLen: 28 });
  rejected({ ...signedInput({ payload: digest, unprotected: new Map([['hashed', true]]) }), expectedPayload: digest });
  rejected(signedInput({ unprotected: new Map([['hashed', 0]]) }));
  rejected(signedInput({ unprotected: new Map() }));
  rejected(signedInput({ payload: null }));
  rejected(signedInput({ aad: new Uint8Array([1]) }));
});

test('requires raw address and algorithm in protected headers and rejects overlapping headers', () => {
  const unsignedAddress = ephemeralAddress;
  const headers = protectedHeaders();
  headers.delete('address');
  rejected(signedInput({ headers: encode(headers) }));
  rejected(signedInput({
    headers: encode(headers), unprotected: unhashedHeaders().set('address', bytes(unsignedAddress)),
  }));
  rejected(signedInput({ headers: encode(protectedHeaders().set('address', unsignedAddress)) }));
  rejected(signedInput({ headers: encode(protectedHeaders().set('address', new Tag(64, bytes(unsignedAddress)))) }));
  rejected(signedInput({ unprotected: unhashedHeaders().set('address', bytes(unsignedAddress)) }));
  headers.delete(1);
  headers.set('address', bytes(unsignedAddress));
  rejected(signedInput({ headers: encode(headers), unprotected: unhashedHeaders().set(1, -8) }));
  rejected(signedInput({ unprotected: unhashedHeaders().set(1, -8) }));
});

test('requires matching optional kid byte strings in both COSE objects', () => {
  const kid = bytes('cafe');
  const headers = protectedHeaders().set(4, kid);
  rejected(signedInput({ headers: encode(headers) }));
  rejected(signedInput({ key: encode(keyHeaders().set(2, kid)) }));
  rejected(signedInput({ headers: encode(headers), key: encode(keyHeaders().set(2, bytes('abcd'))) }));
  rejected(signedInput({ headers: encode(headers), key: encode(keyHeaders().set(2, 'cafe')) }));
  rejected(signedInput({
    headers: encode(headers), key: encode(keyHeaders().set(2, kid)),
    unprotected: unhashedHeaders().set(4, kid),
  }));
});

test('rejects malformed CBOR, trailing data, unsupported tags and envelope types', () => {
  for (const bad of ['ff', '84', '9bffffffffffffffff', '7a00010000', '', '0x00', '0', 'gg', '00\n']) {
    rejected({ ...fixed, signature: bad });
    rejected({ ...fixed, key: bad });
  }
  rejected({ ...fixed, signature: fixed.signature + '00' });
  rejected({ ...fixed, key: fixed.key + '00' });
  rejected(signedInput({ headers: Buffer.concat([encode(protectedHeaders()), Buffer.from([0])]) }));
  const sign1 = decode(bytes(fixed.signature));
  rejected({ ...fixed, signature: hex(encode(new Tag(98, sign1))) });
  rejected({ ...fixed, signature: hex(encode(new Tag(18, new Tag(18, sign1)))) });
  rejected({ ...fixed, signature: hex(encode([sign1])) });
  rejected(signedInput({ key: encode(new Tag(24, encode(keyHeaders()))) }));
});

test('rejects duplicate entries in protected, unprotected and key maps', () => {
  rejected(signedInput({ headers: duplicateMap(protectedHeaders(), 1, -8) }));
  rejected(signedInput({ headers: duplicateMap(protectedHeaders(), 'address', bytes(ephemeralAddress)) }));
  rejected(signedInput({ unprotected: duplicateMap(new Map([['hashed', false]]), 'hashed', true) }));
  rejected(signedInput({ key: duplicateMap(keyHeaders(), -2, bytes(fixture.verificationKeyHex)) }));
});

test('rejects nonpreferred lengths, floating labels and other ambiguous encodings', () => {
  const protectedBytes = encode(protectedHeaders());
  assert.equal(protectedBytes[1], 1);
  rejected(signedInput({ headers: Buffer.concat([protectedBytes.subarray(0, 1), Buffer.from([0x18, 1]), protectedBytes.subarray(2)]) }));
  rejected(signedInput({ headers: Buffer.concat([Buffer.from([0xbf]), protectedBytes.subarray(1), Buffer.from([0xff])]) }));
  rejected(signedInput({ headers: encode(protectedHeaders().set(1, encodedNumber(-8, 'f'))) }));
  rejected(signedInput({ headers: encode(protectedHeaders().set('1', -8)) }));
  rejected(signedInput({ key: encode(keyHeaders().set(-2, new Tag(64, keyBytes))) }));
});

test('rejects unexpected and unsupported critical headers and unexpected value types', () => {
  for (const [label, value] of [[2, ['address']], [2, ['example']], [42, 1], ['hashed', false]]) {
    rejected(signedInput({ headers: encode(protectedHeaders().set(label as number | string, value)) }));
  }
  rejected(signedInput({ unprotected: unhashedHeaders().set(2, ['address']) }));
  rejected(signedInput({ key: encode(keyHeaders().set(-2, [...keyBytes])) }));
  rejected(signedInput({ key: encode(keyHeaders().set(3, '-8')) }));
  rejected({ ...fixed, expectedPayload: fixture.payloadHex as unknown as Uint8Array });
});

test('rejects incorrect lengths, oversized objects and excessive nesting', () => {
  for (const length of [31, 33]) rejected(signedInput({ key: encode(keyHeaders(new Uint8Array(length))) }));
  for (const length of [63, 65]) rejected(signedInput({ signatureBytes: new Uint8Array(length) }));
  rejected({ ...fixed, expectedPayload: new Uint8Array(4097) });
  rejected({ ...fixed, signature: '00'.repeat(5121) });
  rejected({ ...fixed, key: '00'.repeat(513) });
  rejected(signedInput({ headers: new Uint8Array(513) }));
  rejected({ ...fixed, signature: '81'.repeat(128) + fixed.signature });
});

test('accepts a payload at the documented byte limit', () => {
  const payload = new Uint8Array(4096).fill(165);
  assert.deepEqual(verifyCardanoWalletSignature({ ...signedInput({ payload }), expectedPayload: payload }),
    { paymentKeyHash: ephemeralHash });
});
