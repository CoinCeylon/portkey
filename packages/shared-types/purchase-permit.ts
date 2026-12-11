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
