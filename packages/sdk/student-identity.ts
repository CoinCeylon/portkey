import { decodeBuyerPaymentKeyHash, encodeUuid } from './purchase-permit.ts';

export const STUDENT_SECRET_BYTES = 32;
export const STUDENT_COMMITMENT_DOMAIN = 'portkey:student:v1';
export const EVENT_NULLIFIER_DOMAIN = 'portkey:nullifier:v1';
export const PURCHASE_PERMIT_DOMAIN = 'portkey:purchase-permit:v1';
export const ENCRYPTED_BACKUP_KIND = 'portkey-student-backup-encrypted-v1';
export const ENCRYPTED_BACKUP_KDF_ITERATIONS = 210_000;

const hex32Pattern = /^[0-9a-f]{64}$/;

// Standard FIPS 180-4 SHA-256 initial hash values and round constants.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256Digest(input: Uint8Array): Uint8Array {
  const bitLen = BigInt(input.length) * 8n;
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] = 0x80;
  new DataView(padded.buffer).setBigUint64(paddedLen - 8, bitLen, false);

  const hash = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);
  const view = new DataView(padded.buffer);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, hash[i], false);
  w.fill(0);
  padded.fill(0);
  return out;
}

export function bytesToLowerHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function lowerHexToBytes(value: string, byteLength: number, label: string): Uint8Array {
  if (typeof value !== 'string' || value.length !== byteLength * 2 || !/^[0-9a-f]+$/.test(value)) {
    throw new Error(`${label} must be ${byteLength} bytes of lowercase hex.`);
  }
  const out = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i++) {
    out[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function padDomain32(label: string): Uint8Array {
  const domain = new Uint8Array(32);
  domain.set(new TextEncoder().encode(label));
  return domain;
}

function encodeUint128Le(value: bigint): Uint8Array {
  if (value < 0n || value >= 1n << 128n) throw new Error('Expected a Uint<128> value.');
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, value & 0xffff_ffff_ffff_ffffn, true);
  view.setBigUint64(8, value >> 64n, true);
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function assertValidStudentSecret(secret: Uint8Array): void {
  if (!(secret instanceof Uint8Array) || secret.length !== STUDENT_SECRET_BYTES) {
    throw new Error('Expected a 32-byte student credential secret.');
  }
  let nonzero = false;
  for (let i = 0; i < secret.length; i++) {
    if (secret[i] !== 0) {
      nonzero = true;
      break;
    }
  }
  if (!nonzero) {
    throw new Error('Student credential secret cannot be all zero bytes.');
  }
}

export function generateStudentSecret(
  randomBytesFn: (length: number) => Uint8Array = (length) => {
    const cryptoApi = globalThis.crypto;
    if (!cryptoApi?.getRandomValues) {
      throw new Error('Secure random generation is unavailable in this environment.');
    }
    return cryptoApi.getRandomValues(new Uint8Array(length));
  },
): Uint8Array {
  for (let attempt = 0; attempt < 3; attempt++) {
    const bytes = new Uint8Array(randomBytesFn(STUDENT_SECRET_BYTES));
    if (bytes.length !== STUDENT_SECRET_BYTES) {
      bytes.fill(0);
      throw new Error('Expected 32 random bytes for the student credential secret.');
    }
    try {
      assertValidStudentSecret(bytes);
      return bytes;
    } catch {
      bytes.fill(0);
    }
  }
  throw new Error('Could not generate a valid student credential secret.');
}

/** Matches Compact `deriveStudentCommitment(secret: Bytes<32>): Bytes<32>`. */
export function deriveStudentCommitmentBytes(secret: Uint8Array): Uint8Array {
  assertValidStudentSecret(secret);
  const preimage = concatBytes([padDomain32(STUDENT_COMMITMENT_DOMAIN), secret]);
  try {
    return sha256Digest(preimage);
  } finally {
    preimage.fill(0);
  }
}

export function deriveStudentCommitmentHex(secret: Uint8Array): string {
  return bytesToLowerHex(deriveStudentCommitmentBytes(secret));
}

/** Matches Compact `deriveEventNullifier(address: Bytes<32>, eventId: Uint<128>, secret: Bytes<32>): Bytes<32>`. */
export function deriveEventNullifierBytes(
  contractAddressHex: string,
  eventId: string,
  secret: Uint8Array,
): Uint8Array {
  assertValidStudentSecret(secret);
  const preimage = concatBytes([
    padDomain32(EVENT_NULLIFIER_DOMAIN),
    lowerHexToBytes(contractAddressHex, 32, 'Midnight contract address'),
    encodeUint128Le(encodeUuid(eventId, 'Event ID')),
    secret,
  ]);
  try {
    return sha256Digest(preimage);
  } finally {
    preimage.fill(0);
  }
}

export function deriveEventNullifierHex(
  contractAddressHex: string,
  eventId: string,
  secret: Uint8Array,
): string {
  return bytesToLowerHex(deriveEventNullifierBytes(contractAddressHex, eventId, secret));
}

/** Matches Compact `derivePurchasePermitId(...)` and `locatePurchasePermit(...)`. */
export function derivePurchasePermitIdBytes(
  contractAddressHex: string,
  request: { eventId: string; tierId: string; buyerPaymentKeyHash: string },
  secret: Uint8Array,
): Uint8Array {
  const nullifier = deriveEventNullifierBytes(contractAddressHex, request.eventId, secret);
  const preimage = concatBytes([
    padDomain32(PURCHASE_PERMIT_DOMAIN),
    lowerHexToBytes(contractAddressHex, 32, 'Midnight contract address'),
    encodeUint128Le(encodeUuid(request.eventId, 'Event ID')),
    encodeUint128Le(encodeUuid(request.tierId, 'Tier ID')),
    decodeBuyerPaymentKeyHash(request.buyerPaymentKeyHash),
    nullifier,
  ]);
  try {
    return sha256Digest(preimage);
  } finally {
    nullifier.fill(0);
    preimage.fill(0);
  }
}

export function locatePurchasePermitHex(
  contractAddressHex: string,
  request: { eventId: string; tierId: string; buyerPaymentKeyHash: string },
  secret: Uint8Array,
): string {
  return bytesToLowerHex(derivePurchasePermitIdBytes(contractAddressHex, request, secret));
}

export type EncryptedStudentBackupV1 = {
  kind: typeof ENCRYPTED_BACKUP_KIND;
  version: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: typeof ENCRYPTED_BACKUP_KDF_ITERATIONS;
  saltHex: string;
  cipher: 'AES-256-GCM';
  ivHex: string;
  ciphertextHex: string;
  commitmentHex: string;
  createdAt: string;
  universityEmail?: string;
  deployment?: string;
};

export type RecoveredStudentCredential = {
  secret: Uint8Array;
  commitmentHex: string;
  format: 'cli-raw-32' | 'encrypted-json-v1' | 'hex-64';
  universityEmail?: string;
  deployment?: string;
};

export class StudentBackupPassphraseRequiredError extends Error {
  constructor(message = 'Enter the backup passphrase to unlock this credential file.') {
    super(message);
    this.name = 'StudentBackupPassphraseRequiredError';
  }
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto is unavailable for student credential backup operations.');
  }
  return subtle;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function deriveBackupAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const subtle = getSubtleCrypto();
  const baseKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

/** Exports a raw 32-byte copy matching `apps/backend/scripts/credential-client.ts` files. */
export function exportRawStudentSecretBytes(secret: Uint8Array): Uint8Array {
  assertValidStudentSecret(secret);
  return new Uint8Array(secret);
}

export async function encryptStudentCredentialBackup(
  secret: Uint8Array,
  passphrase: string,
  meta?: { universityEmail?: string; deployment?: string },
): Promise<EncryptedStudentBackupV1> {
  assertValidStudentSecret(secret);
  if (typeof passphrase !== 'string' || passphrase.trim().length < 8) {
    throw new Error('Use a backup passphrase of at least 8 characters.');
  }
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new Error('Secure random generation is unavailable.');
  }
  const salt = cryptoApi.getRandomValues(new Uint8Array(16));
  const iv = cryptoApi.getRandomValues(new Uint8Array(12));
  const commitmentHex = deriveStudentCommitmentHex(secret);
  const key = await deriveBackupAesKey(passphrase, salt, ENCRYPTED_BACKUP_KDF_ITERATIONS, 'encrypt');
  const encryptedBuffer = await getSubtleCrypto().encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: new TextEncoder().encode(commitmentHex),
    },
    key,
    toArrayBuffer(secret),
  );
  return {
    kind: ENCRYPTED_BACKUP_KIND,
    version: 1,
    kdf: 'PBKDF2-SHA256',
    iterations: ENCRYPTED_BACKUP_KDF_ITERATIONS,
    saltHex: bytesToLowerHex(salt),
    cipher: 'AES-256-GCM',
    ivHex: bytesToLowerHex(iv),
    ciphertextHex: bytesToLowerHex(new Uint8Array(encryptedBuffer)),
    commitmentHex,
    createdAt: new Date().toISOString(),
    ...(meta?.universityEmail ? { universityEmail: meta.universityEmail } : {}),
    ...(meta?.deployment ? { deployment: meta.deployment } : {}),
  };
}

export async function recoverStudentCredentialSecret(
  fileBytes: Uint8Array,
  passphrase?: string,
): Promise<RecoveredStudentCredential> {
  if (!(fileBytes instanceof Uint8Array)) {
    throw new Error('Invalid credential backup file.');
  }
  if (fileBytes.byteLength === STUDENT_SECRET_BYTES) {
    const secret = new Uint8Array(fileBytes);
    assertValidStudentSecret(secret);
    return {
      secret,
      commitmentHex: deriveStudentCommitmentHex(secret),
      format: 'cli-raw-32',
    };
  }
  if (fileBytes.byteLength === 0 || fileBytes.byteLength > 32_768) {
    throw new Error('Unsupported student credential backup size.');
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(fileBytes).trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) {
    const secret = lowerHexToBytes(text.toLowerCase(), STUDENT_SECRET_BYTES, 'Student credential secret');
    assertValidStudentSecret(secret);
    return {
      secret,
      commitmentHex: deriveStudentCommitmentHex(secret),
      format: 'hex-64',
    };
  }

  let parsed: EncryptedStudentBackupV1;
  try {
    parsed = JSON.parse(text) as EncryptedStudentBackupV1;
  } catch {
    throw new Error('Select a valid 32-byte CLI .secret file or an encrypted Portkey student backup JSON.');
  }

  if (
    !parsed ||
    parsed.kind !== ENCRYPTED_BACKUP_KIND ||
    parsed.version !== 1 ||
    parsed.kdf !== 'PBKDF2-SHA256' ||
    parsed.cipher !== 'AES-256-GCM' ||
    !Number.isSafeInteger(parsed.iterations) ||
    parsed.iterations < 100_000 ||
    parsed.iterations > 5_000_000 ||
    !hex32Pattern.test(parsed.commitmentHex)
  ) {
    throw new Error('Unrecognized Portkey student backup file format.');
  }

  if (!passphrase) {
    throw new StudentBackupPassphraseRequiredError();
  }

  const salt = lowerHexToBytes(parsed.saltHex, 16, 'Backup salt');
  const iv = lowerHexToBytes(parsed.ivHex, 12, 'Backup IV');
  const ciphertext = lowerHexToBytes(parsed.ciphertextHex, 48, 'Backup ciphertext');
  const key = await deriveBackupAesKey(passphrase, salt, parsed.iterations, 'decrypt');

  let plainBuffer: ArrayBuffer;
  try {
    plainBuffer = await getSubtleCrypto().decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: new TextEncoder().encode(parsed.commitmentHex),
      },
      key,
      toArrayBuffer(ciphertext),
    );
  } catch {
    throw new Error('Incorrect backup passphrase or modified backup file.');
  }

  const secret = new Uint8Array(plainBuffer);
  if (secret.byteLength !== STUDENT_SECRET_BYTES) {
    secret.fill(0);
    throw new Error('Decrypted backup did not contain a 32-byte student key.');
  }
  assertValidStudentSecret(secret);
  const commitmentHex = deriveStudentCommitmentHex(secret);
  if (commitmentHex !== parsed.commitmentHex) {
    secret.fill(0);
    throw new Error('Backup commitment verification failed.');
  }
  return {
    secret,
    commitmentHex,
    format: 'encrypted-json-v1',
    universityEmail: typeof parsed.universityEmail === 'string' ? parsed.universityEmail : undefined,
    deployment: typeof parsed.deployment === 'string' ? parsed.deployment : undefined,
  };
}
