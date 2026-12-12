// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { MeshTxBuilder, cst, type UTxO } from '@meshsdk/core';
import { blake2b } from '@noble/hashes/blake2.js';
import { MIN_SCRIPT_LOVELACE } from '../../../../packages/sdk/cardano/blueprint.ts';
import {
  SPEND_REDEEM_REDEEMER,
  deriveRegistryBeaconName,
  encodeEventRegistryDatum,
  encodeMintRegistryRedeemer,
  encodeTicketRefDatum,
} from '../../../../packages/sdk/cardano/datum.ts';
import type { EventRegistryData, TicketRefData } from '../../../../packages/shared-types/cardano.ts';
import { findTicketRefByAssetId, type CardanoChainClient } from './queries.ts';
import {
  lovelaceOfUtxo,
  selectRelayerCollateral,
  type BlockfrostLikeProvider,
  type RelayerWalletHandle,
} from './relayer.ts';

const blake2b256 = (data: Uint8Array) => blake2b(data, { dkLen: 32 });

export function createTxBuilder(provider?: BlockfrostLikeProvider) {
  return new MeshTxBuilder({
    ...(provider ? { fetcher: provider, submitter: provider, evaluator: provider } : {}),
    network: 'preprod',
  });
}

export async function mintEventRegistryOnPreprod(params: {
  provider: BlockfrostLikeProvider;
  relayer: RelayerWalletHandle;
  scriptCbor: string;
  policyId: string;
  scriptAddress: string;
  registry: EventRegistryData;
}): Promise<{ txHash: string; beaconUnit: string }> {
  const { provider, relayer, scriptCbor, policyId, scriptAddress, registry } = params;
  const relayerUtxos = await relayer.getUtxos();
  if (relayerUtxos.length === 0) {
    throw new Error('Relayer wallet has no Preprod tADA UTxOs. Fund it from the Cardano Preprod faucet.');
  }
  const collateral = selectRelayerCollateral(relayerUtxos);
  const beaconAssetName = deriveRegistryBeaconName(blake2b256, registry.eventId);
  const beaconUnit = policyId.toLowerCase() + beaconAssetName;

  const txBuilder = createTxBuilder(provider);
  const unsignedTx = await txBuilder
    .mintPlutusScriptV3()
    .mint('1', policyId, beaconAssetName)
    .mintingScript(scriptCbor)
    .mintRedeemerValue(encodeMintRegistryRedeemer(registry.eventId), 'JSON')
    .txOut(scriptAddress, [
      { unit: 'lovelace', quantity: String(MIN_SCRIPT_LOVELACE) },
      { unit: beaconUnit, quantity: '1' },
    ])
    .txOutInlineDatumValue(encodeEventRegistryDatum(registry), 'JSON')
    .txInCollateral(collateral.input.txHash, collateral.input.outputIndex, collateral.output.amount, collateral.output.address)
    .requiredSignerHash(relayer.pkh)
    .changeAddress(relayer.address)
    .selectUtxosFrom(relayerUtxos)
    .complete();

  const signedTx = await relayer.signTx(unsignedTx, true);
  const txHash = await provider.submitTx(signedTx);
  return { txHash, beaconUnit };
}

export async function redeemTicketOnPreprod(params: {
  provider: BlockfrostLikeProvider;
  client: CardanoChainClient;
  relayer: RelayerWalletHandle;
  scriptCbor: string;
  policyId: string;
  scriptAddress: string;
  assetId: string;
}): Promise<{ txHash: string }> {
  const { provider, client, relayer, scriptCbor, policyId, scriptAddress, assetId } = params;
  const ref = await findTicketRefByAssetId(client, policyId, scriptAddress, assetId);
  if (!ref) {
    throw new Error(`TicketRef UTxO not found on Preprod for asset ${assetId}`);
  }
  if (ref.ticket.extra.status !== 'active') {
    throw new Error(`Cannot redeem ticket in status ${ref.ticket.extra.status}`);
  }

  const relayerUtxos = await relayer.getUtxos();
  if (relayerUtxos.length === 0) {
    throw new Error('Relayer wallet has no Preprod tADA UTxOs for redeem fee.');
  }
  const collateral = selectRelayerCollateral(relayerUtxos);
  const existingLovelace = lovelaceOfUtxo(ref.utxo);
  const lockedLovelace = existingLovelace >= BigInt(MIN_SCRIPT_LOVELACE) ? existingLovelace : BigInt(MIN_SCRIPT_LOVELACE);

  const nextTicket: TicketRefData = {
    ...ref.ticket,
    extra: {
      ...ref.ticket.extra,
      status: 'redeemed',
      askPriceLovelace: undefined,
    },
  };

  const txBuilder = createTxBuilder(provider);
  const unsignedTx = await txBuilder
    .spendingPlutusScriptV3()
    .txIn(ref.utxo.input.txHash, ref.utxo.input.outputIndex, ref.utxo.output.amount, ref.utxo.output.address)
    .txInScript(scriptCbor)
    .txInInlineDatumPresent()
    .txInRedeemerValue(SPEND_REDEEM_REDEEMER, 'JSON')
    .txOut(scriptAddress, [
      { unit: 'lovelace', quantity: lockedLovelace.toString() },
      { unit: ref.unit100, quantity: '1' },
    ])
    .txOutInlineDatumValue(encodeTicketRefDatum(nextTicket), 'JSON')
    .txInCollateral(collateral.input.txHash, collateral.input.outputIndex, collateral.output.amount, collateral.output.address)
    .requiredSignerHash(relayer.pkh)
    .changeAddress(relayer.address)
    .selectUtxosFrom(relayerUtxos)
    .complete();

  const signedTx = await relayer.signTx(unsignedTx, true);
  const txHash = await provider.submitTx(signedTx);
  return { txHash };
}

export function inspectStudentResaleTx(params: {
  txHex: string;
  targetUtxo: UTxO;
  relayerUtxos: UTxO[];
  requiredSignerPkh: string;
}): { ok: boolean; reason?: string } {
  try {
    const parsed = cst.Transaction.fromCbor(cst.TxCBOR(params.txHex));
    const body = parsed.body();
    const inputs = body.inputs().values().map((inp) => ({
      txHash: inp.transactionId().toString().toLowerCase(),
      outputIndex: Number(inp.index()),
    }));

    const spendsTarget = inputs.some(
      (i) =>
        i.txHash === params.targetUtxo.input.txHash.toLowerCase() &&
        i.outputIndex === params.targetUtxo.input.outputIndex,
    );
    if (!spendsTarget) {
      return { ok: false, reason: 'Transaction does not spend the listed TicketRef UTxO' };
    }

    const relayerSet = new Set(params.relayerUtxos.map((u) => `${u.input.txHash.toLowerCase()}#${u.input.outputIndex}`));
    if (inputs.some((i) => relayerSet.has(`${i.txHash}#${i.outputIndex}`))) {
      return { ok: false, reason: 'Transaction cannot spend relayer UTxOs' };
    }

    const reqSigners = body.requiredSigners()?.values().map((s) => s.toString().toLowerCase()) ?? [];
    if (!reqSigners.includes(params.requiredSignerPkh.toLowerCase())) {
      return { ok: false, reason: 'Transaction does not include platform_relayer_pkh in required_signers' };
    }

    if (body.mint() && body.mint()!.size > 0) {
      return { ok: false, reason: 'Resale transaction must not mint tokens' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Malformed Cardano transaction CBOR' };
  }
}
