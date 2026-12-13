// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { getOutputMinLovelace, MeshTxBuilder, resolveTxHash } from '@meshsdk/core';
import { blake2b } from '@noble/hashes/blake2.js';
import { inlineAssetOutput } from '../../../../packages/sdk/cardano/inline-output.ts';
import {
  deriveRegistryBeaconName,
  encodeEventRegistryDatum,
  encodeMintRegistryRedeemer,
} from '../../../../packages/sdk/cardano/datum.ts';
import type { EventRegistryData } from '../../../../packages/shared-types/cardano.ts';
import {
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

export async function prepareEventRegistryOnPreprod(params: {
  provider: BlockfrostLikeProvider;
  relayer: RelayerWalletHandle;
  scriptCbor: string;
  policyId: string;
  scriptAddress: string;
  registry: EventRegistryData;
}): Promise<{ txHash: string; signedTx: string }> {
  const { provider, relayer, scriptCbor, policyId, scriptAddress, registry } = params;
  const relayerUtxos = await relayer.getUtxos();
  if (relayerUtxos.length === 0) {
    throw new Error('Relayer wallet has no Preprod tADA UTxOs. Fund it from the Cardano Preprod faucet.');
  }
  const collateral = selectRelayerCollateral(relayerUtxos);
  const beaconAssetName = deriveRegistryBeaconName(blake2b256, registry.eventId);
  const beaconUnit = policyId.toLowerCase() + beaconAssetName;

  const parameters = await provider.fetchProtocolParameters(Number.NaN);
  const registryOutput = inlineAssetOutput(scriptAddress, beaconUnit, encodeEventRegistryDatum(registry),
    (output) => getOutputMinLovelace(output, parameters.coinsPerUtxoSize));

  const txBuilder = createTxBuilder(provider);
  const unsignedTx = await txBuilder
    .mintPlutusScriptV3()
    .mint('1', policyId, beaconAssetName)
    .mintingScript(scriptCbor)
    .mintRedeemerValue(encodeMintRegistryRedeemer(registry.eventId), 'JSON')
    .txOut(scriptAddress, registryOutput.amount)
    .txOutInlineDatumValue(registryOutput.datum.data.content, 'JSON')
    .txInCollateral(collateral.input.txHash, collateral.input.outputIndex, collateral.output.amount, collateral.output.address)
    .requiredSignerHash(relayer.pkh)
    .changeAddress(relayer.address)
    .selectUtxosFrom(relayerUtxos.filter(({ input }) =>
      input.txHash !== collateral.input.txHash || input.outputIndex !== collateral.input.outputIndex))
    .complete();

  const signedTx = await relayer.signTx(unsignedTx, true);
  const txHash = resolveTxHash(unsignedTx);
  if (resolveTxHash(signedTx) !== txHash) throw new Error('Relayer changed the prepared transaction identity');
  return { txHash, signedTx };
}
