import { randomBytes } from 'node:crypto';
import { CompactTypeBytes, CompactTypeVector, encodeContractAddress, persistentHash, type ContractAddress, type MerkleTreePath } from '@midnight-ntwrk/compact-runtime';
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
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid)) {
    throw new Error('Event ID must be a canonical lowercase UUID');
  }
  const eventId = BigInt(`0x${uuid.replaceAll('-', '')}`);
  if (eventId === 0n) throw new Error('Event ID cannot be nil');
  return eventId;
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
