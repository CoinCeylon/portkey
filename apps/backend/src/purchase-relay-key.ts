import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

export function readRelaySigningKey(path: string): KeyObject {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || file.uid !== process.getuid?.() ||
          (file.mode & 0o077) !== 0 || file.size === 0 || file.size > 4096) {
        throw new Error('Unsafe signing key file');
      }
      const bytes = readFileSync(fd);
      try {
        const key = createPrivateKey(bytes);
        if (key.asymmetricKeyType !== 'ed25519') throw new Error('Unexpected signing key type');
        return key;
      } finally {
        bytes.fill(0);
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    throw new Error('Expected an owner-only regular file containing an Ed25519 PKCS#8 PEM private key');
  }
}

export function relayVerificationKey(key: KeyObject): string {
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') {
    throw new Error('Expected an Ed25519 private key');
  }
  const { x } = createPublicKey(key).export({ format: 'jwk' });
  if (!x) throw new Error('Missing Ed25519 public key');
  return Buffer.from(x, 'base64url').toString('hex');
}

export function readConfiguredRelaySigningKey(keyFile: string, expectedVerificationKey: string) {
  const key = readRelaySigningKey(keyFile);
  if (relayVerificationKey(key) !== expectedVerificationKey) throw new Error('Relay signing key does not match the configured verification key');
  return key;
}
