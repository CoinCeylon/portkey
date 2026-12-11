import { createHash, createPrivateKey, createPublicKey, verify } from 'node:crypto';
import { encodePurchaseAuthorization } from '../../../../packages/sdk/purchase-permit.ts';
import type { PurchasePermitV1, SignedPurchaseAuthorizationV1 } from '../../../../packages/shared-types/purchase-permit.ts';
import signedVector from '../../../../tests/purchase-authorization-v1.fixture.json' with { type: 'json' };
import permitVector from '../../../../tests/purchase-permit-v1.fixture.json' with { type: 'json' };

const { destinationGenesisHash, destinationPolicyId, expiresAtUnixMs, ...publicFields } = permitVector.authorization;
export const permit: PurchasePermitV1 = { ...publicFields, protocolVersion: 1, quantity: 1 };
export const route = {
  sourceGenesisHash: permit.sourceGenesisHash, sourceContractAddress: permit.sourceContractAddress,
  destinationGenesisHash, destinationPolicyId,
};
export const ttlMs = 900_000;
export const fixtureTime = Number(expiresAtUnixMs) - ttlMs;
export const finalizedBlock = { hash: 'ab'.repeat(32), height: 100 };

export function fixtureSigningKey() {
  const seed = createHash('sha256').update(signedVector.testKeyLabel, 'utf8').digest();
  return createPrivateKey({
    format: 'der', type: 'pkcs8', key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
  });
}

export function canonicalMessage(envelope: SignedPurchaseAuthorizationV1) {
  return encodePurchaseAuthorization({
    ...envelope.authorization, expiresAtUnixMs: BigInt(envelope.authorization.expiresAtUnixMs),
  });
}

export function verifyRaw(key: string, message: Uint8Array, signature: string) {
  // RFC 8410 Ed25519 SPKI wrapper, independent of the relay's JWK verification path.
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key, 'hex')]);
  return verify(null, message, createPublicKey({ key: spki, format: 'der', type: 'spki' }), Buffer.from(signature, 'hex'));
}
