import { randomBytes } from 'node:crypto';
import { CompactTypeBytes, CompactTypeVector, encodeContractAddress, persistentHash, type ContractAddress, type MerkleTreePath } from '@midnight-ntwrk/compact-runtime';
import { encodeUuid } from '../../../packages/sdk/purchase-permit.ts';
import { pureCircuits, type Ledger, type Witnesses } from '../managed/portkey/contract/index.js';

export type CredentialPath = MerkleTreePath<Uint8Array>;
export type IssuerState = { readonly role: 'issuer'; readonly secret: Uint8Array };
export type StudentState = {
  readonly role: 'student';
  readonly secret: Uint8Array;
  readonly path: CredentialPath;
};
export type PortkeyPrivateState = IssuerState | StudentState;

export function generateCredentialSecret(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

/** Encode a canonical, non-nil UUID as the contract's fixed-width integer. */
export function encodeEventId(uuid: string): bigint {
  return encodeUuid(uuid, 'Event ID');
}

export function encodeTierId(uuid: string): bigint {
  return encodeUuid(uuid, 'Tier ID');
}

export function deriveIssuerCommitment(secret: Uint8Array): Uint8Array {
  const domain = new Uint8Array(32);
  domain.set(new TextEncoder().encode('portkey:issuer:v1'));
  return persistentHash(new CompactTypeVector(2, new CompactTypeBytes(32)), [domain, secret]);
}

export function deriveStudentCommitment(secret: Uint8Array): Uint8Array {
  return pureCircuits.deriveStudentCommitment(secret);
}

export function deriveEventNullifier(address: ContractAddress, eventId: bigint, secret: Uint8Array): Uint8Array {
  return pureCircuits.deriveEventNullifier(encodeContractAddress(address), eventId, secret);
}

export function derivePurchasePermitId(
  address: ContractAddress, eventId: bigint, tierId: bigint, buyerPaymentKeyHash: Uint8Array, nullifier: Uint8Array,
): Uint8Array {
  return pureCircuits.derivePurchasePermitId(encodeContractAddress(address), eventId, tierId, buyerPaymentKeyHash, nullifier);
}

export function findMembershipPath(state: Ledger, commitment: Uint8Array): CredentialPath {
  const path = state.credentials.findPathForLeaf(commitment);
  if (!path) throw new Error('Student commitment is not registered');
  return path;
}

export const portkeyWitnesses: Witnesses<PortkeyPrivateState> = {
  issuerSecret: ({ privateState }) => {
    if (privateState.role !== 'issuer') throw new Error('Issuer private state required');
    return [privateState, privateState.secret];
  },
  studentSecret: ({ privateState }) => {
    if (privateState.role !== 'student') throw new Error('Student private state required');
    return [privateState, privateState.secret];
  },
  membershipPath: ({ privateState }) => {
    if (privateState.role !== 'student') throw new Error('Student private state required');
    return [privateState, privateState.path];
  },
};
