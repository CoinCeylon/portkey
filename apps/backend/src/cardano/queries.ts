// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { deserializeAddress, deserializeDatum, type UTxO } from '@meshsdk/core';
import { blake2b } from '@noble/hashes/blake2.js';
import {
  CIP68_REF_PREFIX,
  CIP68_USER_PREFIX,
} from '../../../../packages/sdk/cardano/blueprint.ts';
import {
  decodeEventRegistryDatum,
  decodeTicketRefDatum,
  deriveRegistryBeaconName,
  type PlutusDataJson,
} from '../../../../packages/sdk/cardano/datum.ts';
import type {
  ChainResaleListingView,
  ChainTicketView,
  CardanoTransactionObservation,
  EventRegistryData,
  TicketRefData,
} from '../../../../packages/shared-types/cardano.ts';

export interface CardanoChainClient {
  fetchScriptUtxos(scriptAddress: string): Promise<UTxO[]>;
  fetchAddressUtxos(address: string): Promise<UTxO[]>;
  fetchTxInfo(txHash: string): Promise<CardanoTransactionObservation>;
  assertPreprod?(): Promise<void>;
  submitTx(txHex: string): Promise<string>;
}

const blake2b256 = (data: Uint8Array) => blake2b(data, { dkLen: 32 });

function tryDecodeDatum(plutusData: string | undefined): PlutusDataJson | null {
  if (!plutusData) return null;
  try {
    return deserializeDatum<PlutusDataJson>(plutusData);
  } catch {
    return null;
  }
}

export async function findEventRegistryUtxo(
  client: CardanoChainClient,
  policyId: string,
  scriptAddress: string,
  eventId: string,
): Promise<{ utxo: UTxO; datum: EventRegistryData; beaconUnit: string } | null> {
  const beaconAssetName = deriveRegistryBeaconName(blake2b256, eventId);
  const beaconUnit = policyId.toLowerCase() + beaconAssetName;
  const utxos = await client.fetchScriptUtxos(scriptAddress);
  for (const utxo of utxos) {
    const hasBeacon = utxo.output.amount.some((a) => a.unit.toLowerCase() === beaconUnit && BigInt(a.quantity) === 1n);
    if (!hasBeacon) continue;
    const raw = tryDecodeDatum(utxo.output.plutusData);
    if (!raw) continue;
    try {
      const datum = decodeEventRegistryDatum(raw);
      if (datum.eventId !== eventId || utxo.output.address !== scriptAddress) continue;
      return { utxo, datum, beaconUnit };
    } catch {
      continue;
    }
  }
  return null;
}

export interface DecodedTicketRefUtxo {
  assetId: string; // 56-hex suffix
  unit100: string;
  unit222: string;
  utxo: UTxO;
  holdsUserToken: boolean;
  ticket: TicketRefData;
}

export async function listTicketRefsAtScript(
  client: CardanoChainClient,
  policyId: string,
  scriptAddress: string,
): Promise<DecodedTicketRefUtxo[]> {
  const lowerPolicy = policyId.toLowerCase();
  const prefix100 = lowerPolicy + CIP68_REF_PREFIX;
  const utxos = await client.fetchScriptUtxos(scriptAddress);
  const results: DecodedTicketRefUtxo[] = [];

  for (const utxo of utxos) {
    const refAsset = utxo.output.amount.find(
      (a) => a.unit.toLowerCase().startsWith(prefix100) && BigInt(a.quantity) === 1n,
    );
    if (!refAsset) continue;
    const unit100 = refAsset.unit.toLowerCase();
    const assetId = unit100.slice(prefix100.length);
    if (assetId.length !== 56) continue;
    const unit222 = lowerPolicy + CIP68_USER_PREFIX + assetId;
    const raw = tryDecodeDatum(utxo.output.plutusData);
    if (!raw) continue;
    try {
      const ticket = decodeTicketRefDatum(raw);
      const holdsUserToken = utxo.output.amount.some((a) => a.unit.toLowerCase() === unit222 && BigInt(a.quantity) === 1n);
      results.push({ assetId, unit100, unit222, utxo, holdsUserToken, ticket });
    } catch {
      continue;
    }
  }
  return results;
}

export async function findTicketRefByAssetId(
  client: CardanoChainClient,
  policyId: string,
  scriptAddress: string,
  assetId: string,
): Promise<DecodedTicketRefUtxo | null> {
  const refs = await listTicketRefsAtScript(client, policyId, scriptAddress);
  const lower = assetId.toLowerCase();
  return refs.find((r) => r.assetId === lower) ?? null;
}

export async function getWalletTickets(
  client: CardanoChainClient,
  policyId: string,
  scriptAddress: string,
  walletAddress: string,
): Promise<ChainTicketView[]> {
  const lowerPolicy = policyId.toLowerCase();
  const prefix222 = lowerPolicy + CIP68_USER_PREFIX;
  const walletPkh = deserializeAddress(walletAddress).pubKeyHash.toLowerCase();
  const [walletUtxos, refs] = await Promise.all([
    client.fetchAddressUtxos(walletAddress),
    listTicketRefsAtScript(client, policyId, scriptAddress),
  ]);

  const refByAssetId = new Map(refs.map((r) => [r.assetId, r]));
  const seen = new Set<string>();
  const tickets: ChainTicketView[] = [];

  // 1. Wallet-held (222) tokens (Active or Redeemed)
  for (const utxo of walletUtxos) {
    for (const a of utxo.output.amount) {
      const unit = a.unit.toLowerCase();
      if (!unit.startsWith(prefix222) || BigInt(a.quantity) < 1n) continue;
      const assetId = unit.slice(prefix222.length);
      const ref = refByAssetId.get(assetId);
      if (!ref || seen.has(assetId)) continue;
      seen.add(assetId);
      tickets.push({
        assetId,
        unit222: ref.unit222,
        unit100: ref.unit100,
        refUtxoTxHash: ref.utxo.input.txHash,
        refUtxoIndex: ref.utxo.input.outputIndex,
        ticket: ref.ticket,
      });
    }
  }

  // 2. Escrow-listed (100)+(222) UTxOs still owned by this seller so they can delist
  for (const ref of refs) {
    if (seen.has(ref.assetId)) continue;
    if (ref.ticket.extra.status === 'listed' && ref.holdsUserToken && ref.ticket.extra.authorizedHolderPkh === walletPkh) {
      seen.add(ref.assetId);
      tickets.push({
        assetId: ref.assetId,
        unit222: ref.unit222,
        unit100: ref.unit100,
        refUtxoTxHash: ref.utxo.input.txHash,
        refUtxoIndex: ref.utxo.input.outputIndex,
        ticket: ref.ticket,
      });
    }
  }

  return tickets;
}

export async function getEventResaleListings(
  client: CardanoChainClient,
  policyId: string,
  scriptAddress: string,
  eventId?: string,
): Promise<ChainResaleListingView[]> {
  const refs = await listTicketRefsAtScript(client, policyId, scriptAddress);
  const listings: ChainResaleListingView[] = [];
  for (const ref of refs) {
    if (ref.ticket.extra.status !== 'listed' || !ref.holdsUserToken) continue;
    if (eventId && ref.ticket.extra.eventId !== eventId.toLowerCase()) continue;
    if (ref.ticket.extra.askPriceLovelace === undefined) continue;
    const refUtxoLovelace = ref.utxo.output.amount.find((asset) => asset.unit === 'lovelace')?.quantity;
    if (!refUtxoLovelace || !/^[1-9][0-9]*$/.test(refUtxoLovelace)) continue;
    listings.push({
      assetId: ref.assetId,
      unit222: ref.unit222,
      unit100: ref.unit100,
      refUtxoTxHash: ref.utxo.input.txHash,
      refUtxoIndex: ref.utxo.input.outputIndex,
      refUtxoLovelace,
      askPriceLovelace: ref.ticket.extra.askPriceLovelace,
      sellerPkh: ref.ticket.extra.authorizedHolderPkh,
      ticket: ref.ticket,
    });
  }
  return listings;
}
