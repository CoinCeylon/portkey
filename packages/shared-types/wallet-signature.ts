/** Hex-encoded CBOR returned by CIP-30 signData(). */
export interface CardanoDataSignature {
  signature: string;
  key: string;
}

/** Exact server-issued bytes to pass to the wallet for this session and operation. */
export interface CardanoWalletChallenge {
  challengeId: string;
  addressHex: string;
  payloadHex: string;
  expiresAtUnixMs: number;
}
