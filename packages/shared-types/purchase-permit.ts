export const PURCHASE_PERMIT_VERSION = 1 as const;

/** Canonical lowercase hex strings, with no 0x prefix. Lengths are in bytes. */
export interface PurchasePermitV1 {
  protocolVersion: typeof PURCHASE_PERMIT_VERSION;
  sourceGenesisHash: string; // 32
  sourceContractAddress: string; // 32
  permitId: string; // 32
  eventId: string; // non-nil lowercase UUID, 16 when encoded
  tierId: string; // non-nil lowercase UUID, 16 when encoded
  buyerPaymentKeyHash: string; // 28
  quantity: 1;
}

export interface PurchaseAuthorizationV1 extends PurchasePermitV1 {
  destinationGenesisHash: string; // 32
  destinationPolicyId: string; // 28
  expiresAtUnixMs: bigint; // uint64, exclusive
}

/** JSON envelope. The key and finalized block are metadata outside the signed bytes. */
export interface SignedPurchaseAuthorizationV1 {
  authorization: Omit<PurchaseAuthorizationV1, 'expiresAtUnixMs'> & { expiresAtUnixMs: string };
  verificationKey: string; // 32 raw Ed25519 public key bytes as lowercase hex
  signature: string; // 64 raw Ed25519 signature bytes as lowercase hex
  finalizedBlock: { height: number; hash: string };
}
