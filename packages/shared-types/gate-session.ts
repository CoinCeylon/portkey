/** Cardano testnet Shelley genesis identity and the exact user-token asset bytes as lowercase hex. */
export interface CardanoTicketIdentity {
  destinationGenesisHash: string; // 32 bytes
  policyId: string; // 28 bytes
  assetNameHex: string; // 0 to 32 bytes
}

export interface GateSessionInfo {
  gateSessionId: string;
  ticket: CardanoTicketIdentity;
  eventId: string;
  tierId: string;
  temporaryPublicKey: string; // 32 raw Ed25519 public-key bytes as lowercase hex
  createdAtUnixMs: number;
  expiresAtUnixMs: number;
  state: 'active' | 'expired' | 'revoked' | 'invalidated';
}

/** B7.2a wire design. See docs/gate-sessions.md for the exact unsigned bytes. */
export interface GateQrPayloadV1 {
  domain: 'portkey:gate-qr';
  version: 1;
  gateSessionId: string;
  ticket: CardanoTicketIdentity;
  eventId: string;
  timeSlot: number; // Unix milliseconds divided by 30,000, rounded down
  expiresAtUnixMs: number;
  signature: string; // 64 raw Ed25519 signature bytes as lowercase hex
}
