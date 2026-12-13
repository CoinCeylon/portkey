// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

export type TicketStatusTag = 'active' | 'listed' | 'redeemed';

export interface TicketStateData {
  eventId: string; // canonical lowercase UUID
  tierId: string; // canonical lowercase UUID
  faceValueLovelace: number;
  maxResaleBps: number;
  royaltyBps: number;
  organizerPkh: string; // 56 hex
  authorizedHolderPkh: string; // 56 hex
  studentOnly: boolean;
  status: TicketStatusTag;
  askPriceLovelace?: number;
}

export interface TierConfigData {
  tierId: string; // canonical lowercase UUID
  priceLovelace: number;
  supply: number;
  sold: number;
  studentOnly: boolean;
}

export interface EventRegistryData {
  eventId: string;
  sourceGenesisHash: string; // 64 hex
  sourceContractAddress: string; // 64 hex
  relayVerificationKey: string; // 64 hex
  organizerPkh: string; // 56 hex
  maxResaleBps: number;
  royaltyBps: number;
  tiers: TierConfigData[];
  consumedPermits: string[]; // array of 64 hex permit IDs
}

export interface TicketRefData {
  name: string;
  image?: string;
  description?: string;
  version: number;
  extra: TicketStateData;
}

export interface CardanoPublicConfig {
  enabled: boolean;
  network: 'preprod';
  networkId: 0;
  policyId: string | null;
  scriptAddress: string | null;
  relayerPkh: string | null;
  destinationGenesisHash: string;
  explorerBaseUrl: string;
  referenceRateLkrPerAda: number;
}

export const CARDANO_PREPROD_CONFIRMATION_DEPTH = 3;

export type CardanoTransactionObservation =
  | { state: 'awaiting_confirmation' }
  | { state: 'confirmed' | 'failed'; blockHeight: number; blockHash: string; confirmations: number };

export type CardanoTransactionStatus = CardanoTransactionObservation & {
  txHash: string;
  confirmed: boolean;
  explorerUrl: string;
};

export interface ChainTicketView {
  assetId: string; // 64 hex suffix (28B suffix = 56 hex chars)
  unit222: string; // policyId + '000de140' + suffix
  unit100: string; // policyId + '000643b0' + suffix
  refUtxoTxHash: string;
  refUtxoIndex: number;
  refUtxoLovelace: string;
  ticket: TicketRefData;
}

export interface ChainResaleListingView {
  assetId: string;
  unit222: string;
  unit100: string;
  refUtxoTxHash: string;
  refUtxoIndex: number;
  refUtxoLovelace: string;
  askPriceLovelace: number;
  sellerPkh: string;
  ticket: TicketRefData;
}

export interface GateDelegationV1 {
  domain: 'portkey:gate-session:v1';
  assetId: string;
  eventId: string;
  gatePubKey: string; // 64 hex raw Ed25519 public key
  validUntil: number; // Unix ms
  walletAddressHex: string;
  signature: string; // CIP-8 COSE_Sign1 hex
  key: string; // CIP-8 COSE_Key hex
}

export interface GateQrEnvelopeV1 {
  v: 1;
  assetId: string;
  eventId: string;
  ts: number; // Unix ms
  sig: string; // 128 hex Ed25519 signature over `${assetId}|${ts}`
  delegation: GateDelegationV1;
}

export interface GateScanRecord {
  assetId: string;
  eventId: string;
  tierId: string | null;
  gate: string | null;
  holderPkh: string;
  checkedInAt: number;
  redeemState: 'queued' | 'submitted' | 'confirmed' | 'failed';
  redeemTxHash: string | null;
  explorerUrl: string | null;
}
