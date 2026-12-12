import { timingSafeEqual } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { decode, encode, Tag, type DecodeOptions } from 'cbor2';
import type { CardanoDataSignature } from '../../../packages/shared-types/wallet-signature.ts';
import { parseCardanoPaymentAddress } from './cardano-address.ts';

const MAX_PAYLOAD_BYTES = 4096;
const MAX_SIGN1_BYTES = 5120;
const MAX_KEY_BYTES = 512;
const MAX_PROTECTED_BYTES = 512;
const EDDSA = -8;
const COSE_SIGN1_TAG = 18;

const decodeOptions: DecodeOptions = {
  preferMap: true,
  ignoreGlobalTags: true,
  maxDepth: 8,
  requirePreferred: true,
  rejectDuplicateKeys: true,
  rejectStreaming: true,
  rejectFloats: true,
  rejectSimple: true,
  rejectUndefined: true,
};

const protectedLabels = new Set([1, 4, 'address']);
const unprotectedLabels = new Set([4, 'hashed']);
const keyLabels = new Set([1, 2, 3, 4, -1, -2]);

export interface WalletSignatureInput extends CardanoDataSignature {
  addressHex: string;
  expectedPayload: Uint8Array;
  expectedPaymentKeyHash?: string;
}

function decodeHexObject(value: string, maxBytes: number): unknown {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxBytes * 2 ||
      value.length % 2 !== 0 || /[^0-9a-f]/i.test(value)) {
    throw new Error('Invalid COSE hex');
  }
  const bytes = Buffer.from(value, 'hex');
  // Preserve CBOR byte strings as Uint8Array for Sig_structure encoding.
  return decode(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), decodeOptions);
}

function hasOnlyLabels(value: unknown, allowed: ReadonlySet<number | string>): value is Map<number | string, unknown> {
  return value instanceof Map && [...value.keys()].every((label) => allowed.has(label));
}

function matchesBytes(value: unknown, expected: Uint8Array): value is Uint8Array {
  return value instanceof Uint8Array && value.length === expected.length && timingSafeEqual(value, expected);
}

/** Verify one application-supplied message and return its wallet payment key hash, or null. */
export function verifyCardanoWalletSignature(input: WalletSignatureInput): { paymentKeyHash: string } | null {
  try {
    const { addressHex, expectedPayload, expectedPaymentKeyHash, signature, key } = input;
    const address = parseCardanoPaymentAddress(addressHex);
    if (!address || !(expectedPayload instanceof Uint8Array) || expectedPayload.length > MAX_PAYLOAD_BYTES ||
        (expectedPaymentKeyHash !== undefined && expectedPaymentKeyHash !== address.paymentKeyHash)) return null;

    const signed = decodeHexObject(signature, MAX_SIGN1_BYTES);
    const sign1 = signed instanceof Tag && signed.tag === COSE_SIGN1_TAG ? signed.contents : signed;
    if (!Array.isArray(sign1) || sign1.length !== 4) return null;
    const [protectedBytes, unprotected, payload, signatureBytes] = sign1 as unknown[];
    if (!(protectedBytes instanceof Uint8Array) || protectedBytes.length === 0 ||
        protectedBytes.length > MAX_PROTECTED_BYTES || !(signatureBytes instanceof Uint8Array) ||
        signatureBytes.length !== 64 || !matchesBytes(payload, expectedPayload)) return null;

    const headers = decode(protectedBytes, decodeOptions);
    if (!hasOnlyLabels(headers, protectedLabels) || !hasOnlyLabels(unprotected, unprotectedLabels) ||
        headers.get(1) !== EDDSA || unprotected.get('hashed') !== false ||
        !matchesBytes(headers.get('address'), Buffer.from(addressHex, 'hex')) ||
        (headers.has(4) && unprotected.has(4))) return null;

    const coseKey = decodeHexObject(key, MAX_KEY_BYTES);
    if (!hasOnlyLabels(coseKey, keyLabels) ||
        coseKey.get(1) !== 1 || coseKey.get(3) !== EDDSA || coseKey.get(-1) !== 6) return null;
    if (coseKey.has(4)) {
      const operations = coseKey.get(4);
      if (!Array.isArray(operations) || operations.length !== 1 || operations[0] !== 2) return null;
    }

    const headerKid = headers.get(4) ?? unprotected.get(4);
    if (headers.has(4) || unprotected.has(4) || coseKey.has(2)) {
      if (!(headerKid instanceof Uint8Array) || !matchesBytes(coseKey.get(2), headerKid)) return null;
    }
    const publicKey = coseKey.get(-2);
    if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) return null;

    const paymentKeyHash = Buffer.from(blake2b(publicKey, { dkLen: 28 })).toString('hex');
    if (paymentKeyHash !== address.paymentKeyHash || !ed25519.Point.fromBytes(publicKey).isTorsionFree()) return null;

    const message = encode(['Signature1', protectedBytes, new Uint8Array(0), payload]);
    return ed25519.verify(signatureBytes, message, publicKey, { zip215: false }) ? { paymentKeyHash } : null;
  } catch {
    return null;
  }
}
