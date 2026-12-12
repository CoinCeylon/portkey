import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { blake2b } from '@noble/hashes/blake2.js';
import { encode } from 'cbor2';
import type { CardanoWalletChallenge } from '../../../../packages/shared-types/wallet-signature.ts';

export function syntheticWallet(label: string) {
  const seed = createHash('sha256').update(`Portkey public test wallet: ${label}`).digest();
  const privateKey = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der', type: 'pkcs8',
  });
  const publicKey = createPublicKey(privateKey).export({ format: 'jwk' }).x!;
  const rawKey = Uint8Array.from(Buffer.from(publicKey, 'base64url'));
  const paymentKeyHash = Buffer.from(blake2b(rawKey, { dkLen: 28 })).toString('hex');
  const addressHex = `60${paymentKeyHash}`;
  const key = encode(new Map<number, unknown>([[1, 1], [3, -8], [-1, 6], [-2, rawKey]]));

  return {
    addressHex, paymentKeyHash, publicKeyHex: Buffer.from(rawKey).toString('hex'),
    signChallenge(challenge: CardanoWalletChallenge) {
      const protectedBytes = encode(new Map<number | string, unknown>([
        [1, -8], ['address', Uint8Array.from(Buffer.from(challenge.addressHex, 'hex'))],
      ]));
      const payload = Uint8Array.from(Buffer.from(challenge.payloadHex, 'hex'));
      const signature = Uint8Array.from(sign(null, encode(['Signature1', protectedBytes, new Uint8Array(), payload]), privateKey));
      const sign1 = encode([protectedBytes, new Map([['hashed', false]]), payload, signature]);
      return { challengeId: challenge.challengeId, signature: Buffer.from(sign1).toString('hex'), key: Buffer.from(key).toString('hex') };
    },
  };
}
