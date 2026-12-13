// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0
"use client";

import { blake2b } from "@noble/hashes/blake2.js";
import {
  CIP68_REF_PREFIX,
  CIP68_USER_PREFIX,
  MIN_SCRIPT_LOVELACE,
  PORTKEY_TICKET_COMPILED_CODE,
} from "../../../../packages/sdk/cardano/blueprint.ts";
import {
  SPEND_DELIST_REDEEMER,
  SPEND_RECORD_MINT_REDEEMER,
  compareTxInputs,
  computeResalePayouts,
  deriveTicketAssetNames,
  encodeBuyResaleRedeemer,
  encodeEventRegistryDatum,
  encodeListRedeemer,
  encodeMintTicketRedeemer,
  encodeTicketRefDatum,
} from "../../../../packages/sdk/cardano/datum.ts";
import { inlineAssetOutput } from "../../../../packages/sdk/cardano/inline-output.ts";
import type { EventRegistryData, TicketRefData } from "@shared/cardano.ts";
import type { WalletId } from "../data";
import { addTicketMint } from "./ticket-mint.ts";

const blake2b256 = (data: Uint8Array) => blake2b(data, { dkLen: 32 });

async function deriveClientScript(relayerPkh: string, destinationGenesisHash: string) {
  const { applyParamsToScript, resolveScriptHash, serializePlutusScript } = await import("@meshsdk/core");
  const scriptCbor = applyParamsToScript(
    PORTKEY_TICKET_COMPILED_CODE,
    [{ bytes: relayerPkh.toLowerCase() }, { bytes: destinationGenesisHash.toLowerCase() }],
    "JSON",
  );
  const policyId = resolveScriptHash(scriptCbor, "V3").toLowerCase();
  const { address: scriptAddress } = serializePlutusScript({ code: scriptCbor, version: "V3" }, undefined, 0);
  return { scriptCbor, policyId, scriptAddress };
}

async function prepareWalletTxContext(walletId: WalletId) {
  const { BrowserWallet, deserializeAddress } = await import("@meshsdk/core");
  const wallet = await BrowserWallet.enable(walletId);
  const networkId = await wallet.getNetworkId();
  if (networkId !== 0) {
    throw new Error("Switch wallet to Cardano Preprod before signing transactions");
  }
  const utxos = await wallet.getUtxos();
  const collateralUtxos = await wallet.getCollateral();
  const collateral = collateralUtxos[0];
  if (!collateral) {
    throw new Error("No Preprod collateral UTxO found. Set up 5 tADA collateral in Wallet first.");
  }
  const changeAddress = await wallet.getChangeAddress();
  const pkh = deserializeAddress(changeAddress).pubKeyHash;
  return { wallet, utxos, collateral, changeAddress, pkh };
}

export async function mintPreprodTicketTx(params: {
  walletId: WalletId;
  relayerPkh: string;
  destinationGenesisHash: string;
  registryUtxo: { txHash: string; outputIndex: number; lovelace: string; beaconUnit: string; datum: EventRegistryData };
  tierId: string;
  ticketName: string;
  organizerAddress?: string;
  buyerPkh: string;
  permit?: { permitId: string; expiresAtUnixMs: string; signature: string };
  requirePreprodCollateral: (txHash: string) => Promise<void>;
  onSignatureRequested: () => void;
  beforeSubmit: (transaction: { txHash: string; assetId: string }) => void;
  submitViaBackend: (txHex: string) => Promise<{ txHash: string }>;
}): Promise<{ txHash: string; assetId: string }> {
  const { MeshTxBuilder, SLOT_CONFIG_NETWORK, getOutputMinLovelace, pubKeyAddress, resolveTxHash, serializeAddressObj, unixTimeToEnclosingSlot } = await import(
    "@meshsdk/core"
  );
  const { wallet, utxos, collateral, changeAddress, pkh } = await prepareWalletTxContext(params.walletId);
  if (pkh !== params.buyerPkh) throw new Error("The Cardano wallet account changed. Reopen checkout with the correct wallet.");
  await params.requirePreprodCollateral(collateral.input.txHash);
  const { scriptCbor, policyId, scriptAddress } = await deriveClientScript(
    params.relayerPkh,
    params.destinationGenesisHash,
  );

  const tierCfg = params.registryUtxo.datum.tiers.find((t) => t.tierId === params.tierId);
  if (!tierCfg) throw new Error("Tier not found inside on-chain EventRegistry");
  if (tierCfg.sold >= tierCfg.supply) throw new Error("This ticket tier is sold out on Cardano.");
  if (tierCfg.studentOnly !== Boolean(params.permit)) throw new Error("Student tier requires a validated purchase authorization.");
  const expiry = params.permit ? Number(params.permit.expiresAtUnixMs) : undefined;
  if (expiry !== undefined && (!Number.isSafeInteger(expiry) || expiry - 10_000 <= Date.now())) {
    throw new Error("The purchase authorization expires too soon to build a transaction.");
  }

  const feeUtxo = utxos.find(
    (u) =>
      !(u.input.txHash === collateral.input.txHash && u.input.outputIndex === collateral.input.outputIndex) &&
      u.output.amount.some((a) => a.unit === "lovelace" && BigInt(a.quantity) >= BigInt(tierCfg.priceLovelace) + 5_000_000n),
  );
  if (!feeUtxo) {
    throw new Error("Insufficient Preprod tADA in a single UTxO for ticket price + fees");
  }

  // Deterministic input ordering so asset suffix matches Aiken `first_input`
  const orderedInputs = [
    { txHash: params.registryUtxo.txHash, outputIndex: params.registryUtxo.outputIndex },
    { txHash: feeUtxo.input.txHash, outputIndex: feeUtxo.input.outputIndex },
  ].sort(compareTxInputs);
  const firstInput = orderedInputs[0]!;
  const names = deriveTicketAssetNames(blake2b256, firstInput.txHash, firstInput.outputIndex);

  const regInAmount = [
    { unit: "lovelace", quantity: params.registryUtxo.lovelace },
    { unit: params.registryUtxo.beaconUnit, quantity: "1" },
  ];

  const nextRegistry: EventRegistryData = {
    ...params.registryUtxo.datum,
    tiers: params.registryUtxo.datum.tiers.map((t) =>
      t.tierId === params.tierId ? { ...t, sold: t.sold + 1 } : t,
    ),
    consumedPermits:
      tierCfg.studentOnly && params.permit
        ? [params.permit.permitId.toLowerCase(), ...params.registryUtxo.datum.consumedPermits]
        : params.registryUtxo.datum.consumedPermits,
  };

  const refDatum: TicketRefData = {
    name: params.ticketName,
    version: 1,
    extra: {
      eventId: params.registryUtxo.datum.eventId,
      tierId: params.tierId,
      faceValueLovelace: tierCfg.priceLovelace,
      maxResaleBps: params.registryUtxo.datum.maxResaleBps,
      royaltyBps: params.registryUtxo.datum.royaltyBps,
      organizerPkh: params.registryUtxo.datum.organizerPkh,
      authorizedHolderPkh: params.buyerPkh.toLowerCase(),
      studentOnly: tierCfg.studentOnly,
      status: "active",
    },
  };

  const organizerBech32 =
    params.organizerAddress ??
    serializeAddressObj(pubKeyAddress(params.registryUtxo.datum.organizerPkh), 0);

  // Both UTxOs are supplied directly. Mesh needs the script size explicitly when there is no fetcher.
  const builder = new MeshTxBuilder({ network: "preprod" })
    .spendingPlutusScriptV3()
    .txIn(params.registryUtxo.txHash, params.registryUtxo.outputIndex, regInAmount, scriptAddress, 0)
    .txInScript(scriptCbor)
    .txInInlineDatumPresent()
    .txInRedeemerValue(SPEND_RECORD_MINT_REDEEMER, "JSON")
    .txIn(feeUtxo.input.txHash, feeUtxo.input.outputIndex, feeUtxo.output.amount, feeUtxo.output.address, 0);
  const mintRedeemer = encodeMintTicketRedeemer({ tierId: params.tierId, buyerPkh: params.buyerPkh, permit: params.permit });

  const registryCoin = BigInt(params.registryUtxo.lovelace);
  const registryFloor = registryCoin > BigInt(MIN_SCRIPT_LOVELACE) ? registryCoin : BigInt(MIN_SCRIPT_LOVELACE);
  const registryOutput = inlineAssetOutput(scriptAddress, params.registryUtxo.beaconUnit,
    encodeEventRegistryDatum(nextRegistry), getOutputMinLovelace, registryFloor);
  const referenceOutput = inlineAssetOutput(scriptAddress, policyId + names.refName, encodeTicketRefDatum(refDatum), getOutputMinLovelace);

  const txBuilder = addTicketMint(builder, policyId, scriptCbor, names, mintRedeemer)
    .txOut(scriptAddress, registryOutput.amount)
    .txOutInlineDatumValue(registryOutput.datum.data.content, "JSON")
    .txOut(scriptAddress, referenceOutput.amount)
    .txOutInlineDatumValue(referenceOutput.datum.data.content, "JSON")
    .txOut(changeAddress, [
      { unit: "lovelace", quantity: String(MIN_SCRIPT_LOVELACE) },
      { unit: `${policyId}${names.userName}`, quantity: "1" },
    ])
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .requiredSignerHash(params.buyerPkh.toLowerCase())
    .changeAddress(changeAddress);

  if (params.buyerPkh.toLowerCase() !== params.registryUtxo.datum.organizerPkh.toLowerCase()) {
    txBuilder.txOut(organizerBech32, [{ unit: "lovelace", quantity: String(tierCfg.priceLovelace) }]);
  }

  if (expiry !== undefined) {
    txBuilder.invalidHereafter(unixTimeToEnclosingSlot(expiry - 10_000, SLOT_CONFIG_NETWORK.preprod));
  }

  const unsignedTx = await txBuilder.complete();
  params.onSignatureRequested();
  const signedTx = await wallet.signTx(unsignedTx, false);
  const txHash = resolveTxHash(unsignedTx);
  if (resolveTxHash(signedTx) !== txHash) throw new Error("The wallet changed the transaction body.");
  params.beforeSubmit({ txHash, assetId: names.suffix });
  const submitted = await params.submitViaBackend(signedTx);
  return { txHash: submitted.txHash, assetId: names.suffix };
}

async function submitEscrowChange(
  wallet: Awaited<ReturnType<typeof prepareWalletTxContext>>["wallet"],
  unsignedTx: string,
  submitViaBackend: (txHex: string) => Promise<{ txHash: string }>,
) {
  const { resolveTxHash } = await import("@meshsdk/core");
  const txHash = resolveTxHash(unsignedTx);
  const signedTx = await wallet.signTx(unsignedTx, false);
  if (resolveTxHash(signedTx) !== txHash) throw new Error("The wallet changed the transaction body.");
  let acknowledged: string;
  try {
    acknowledged = await wallet.submitTx(signedTx);
  } catch {
    // Only the same signed bytes may be retried. Keep the original ID on a lost response.
    try {
      acknowledged = (await submitViaBackend(signedTx)).txHash;
    } catch {
      throw new Error(`Submission uncertain. Check ${txHash} before retrying.`);
    }
  }
  if (acknowledged !== txHash) throw new Error(`Unexpected transaction ID. Check ${txHash} before retrying.`);
  return { txHash };
}

export async function listPreprodTicketTx(params: {
  walletId: WalletId;
  relayerPkh: string;
  destinationGenesisHash: string;
  assetId: string;
  refUtxoTxHash: string;
  refUtxoIndex: number;
  refUtxoLovelace: string;
  ticket: TicketRefData;
  askPriceLovelace: number;
  holderPkh: string;
  submitViaBackend: (txHex: string) => Promise<{ txHash: string }>;
}): Promise<{ txHash: string }> {
  if (params.ticket.extra.studentOnly) throw new Error("Student ticket resale is temporarily unavailable.");
  const { getOutputMinLovelace, MeshTxBuilder } = await import("@meshsdk/core");
  const { wallet, utxos, collateral, changeAddress, pkh } = await prepareWalletTxContext(params.walletId);
  if (pkh !== params.holderPkh || pkh !== params.ticket.extra.authorizedHolderPkh) {
    throw new Error("Reconnect the current ticket holder’s wallet.");
  }
  const { scriptCbor, policyId, scriptAddress } = await deriveClientScript(
    params.relayerPkh,
    params.destinationGenesisHash,
  );
  const unit100 = `${policyId}${CIP68_REF_PREFIX}${params.assetId.toLowerCase()}`;
  const unit222 = `${policyId}${CIP68_USER_PREFIX}${params.assetId.toLowerCase()}`;
  const nextDatum: TicketRefData = {
    ...params.ticket,
    extra: {
      ...params.ticket.extra,
      status: "listed",
      askPriceLovelace: params.askPriceLovelace,
    },
  };

  const continuing = inlineAssetOutput(scriptAddress, [unit100, unit222], encodeTicketRefDatum(nextDatum),
    getOutputMinLovelace, BigInt(params.refUtxoLovelace));
  const unsignedTx = await new MeshTxBuilder({ network: "preprod" })
    .spendingPlutusScriptV3()
    .txIn(
      params.refUtxoTxHash,
      params.refUtxoIndex,
      [
        { unit: "lovelace", quantity: params.refUtxoLovelace },
        { unit: unit100, quantity: "1" },
      ],
      scriptAddress,
      0,
    )
    .txInScript(scriptCbor)
    .txInInlineDatumPresent()
    .txInRedeemerValue(encodeListRedeemer(params.askPriceLovelace), "JSON")
    .txOut(scriptAddress, continuing.amount)
    .txOutInlineDatumValue(continuing.datum.data.content, "JSON")
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .requiredSignerHash(params.holderPkh.toLowerCase())
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos.filter((utxo) =>
      utxo.input.txHash !== collateral.input.txHash || utxo.input.outputIndex !== collateral.input.outputIndex))
    .complete();

  return submitEscrowChange(wallet, unsignedTx, params.submitViaBackend);
}

export async function delistPreprodTicketTx(params: {
  walletId: WalletId;
  relayerPkh: string;
  destinationGenesisHash: string;
  assetId: string;
  refUtxoTxHash: string;
  refUtxoIndex: number;
  refUtxoLovelace: string;
  ticket: TicketRefData;
  holderPkh: string;
  submitViaBackend: (txHex: string) => Promise<{ txHash: string }>;
}): Promise<{ txHash: string }> {
  const { getOutputMinLovelace, MeshTxBuilder } = await import("@meshsdk/core");
  const { wallet, utxos, collateral, changeAddress, pkh } = await prepareWalletTxContext(params.walletId);
  if (pkh !== params.holderPkh || pkh !== params.ticket.extra.authorizedHolderPkh) {
    throw new Error("Reconnect the current ticket holder’s wallet.");
  }
  const { scriptCbor, policyId, scriptAddress } = await deriveClientScript(
    params.relayerPkh,
    params.destinationGenesisHash,
  );
  const unit100 = `${policyId}${CIP68_REF_PREFIX}${params.assetId.toLowerCase()}`;
  const unit222 = `${policyId}${CIP68_USER_PREFIX}${params.assetId.toLowerCase()}`;
  const nextDatum: TicketRefData = {
    ...params.ticket,
    extra: {
      ...params.ticket.extra,
      status: "active",
      askPriceLovelace: undefined,
    },
  };

  const continuing = inlineAssetOutput(scriptAddress, unit100, encodeTicketRefDatum(nextDatum),
    getOutputMinLovelace, BigInt(params.refUtxoLovelace));
  const unsignedTx = await new MeshTxBuilder({ network: "preprod" })
    .spendingPlutusScriptV3()
    .txIn(
      params.refUtxoTxHash,
      params.refUtxoIndex,
      [
        { unit: "lovelace", quantity: params.refUtxoLovelace },
        { unit: unit100, quantity: "1" },
        { unit: unit222, quantity: "1" },
      ],
      scriptAddress,
      0,
    )
    .txInScript(scriptCbor)
    .txInInlineDatumPresent()
    .txInRedeemerValue(SPEND_DELIST_REDEEMER, "JSON")
    .txOut(scriptAddress, continuing.amount)
    .txOutInlineDatumValue(continuing.datum.data.content, "JSON")
    .txOut(changeAddress, [
      { unit: "lovelace", quantity: String(MIN_SCRIPT_LOVELACE) },
      { unit: unit222, quantity: "1" },
    ])
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .requiredSignerHash(params.holderPkh.toLowerCase())
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos.filter((utxo) =>
      utxo.input.txHash !== collateral.input.txHash || utxo.input.outputIndex !== collateral.input.outputIndex))
    .complete();

  return submitEscrowChange(wallet, unsignedTx, params.submitViaBackend);
}

export async function buyPreprodResaleTx(params: {
  walletId: WalletId;
  relayerPkh: string;
  destinationGenesisHash: string;
  assetId: string;
  refUtxoTxHash: string;
  refUtxoIndex: number;
  refUtxoLovelace: string;
  askPriceLovelace: number;
  sellerPkh: string;
  ticket: TicketRefData;
  buyerPkh: string;
  requirePreprodCollateral: (txHash: string) => Promise<void>;
  onSignatureRequested: () => void;
  beforeSubmit: (transaction: { txHash: string; assetId: string }) => void;
  submitViaBackend: (txHex: string) => Promise<{ txHash: string }>;
}): Promise<{ txHash: string }> {
  if (params.ticket.extra.studentOnly) throw new Error("Student ticket resale is temporarily unavailable.");
  const { getOutputMinLovelace, MeshTxBuilder, pubKeyAddress, resolveTxHash, serializeAddressObj } = await import("@meshsdk/core");
  const { wallet, utxos, collateral, changeAddress, pkh } = await prepareWalletTxContext(params.walletId);
  if (pkh !== params.buyerPkh) throw new Error("The Cardano wallet account changed. Reopen checkout with the correct wallet.");
  await params.requirePreprodCollateral(collateral.input.txHash);
  const { scriptCbor, policyId, scriptAddress } = await deriveClientScript(
    params.relayerPkh,
    params.destinationGenesisHash,
  );
  const unit100 = `${policyId}${CIP68_REF_PREFIX}${params.assetId.toLowerCase()}`;
  const unit222 = `${policyId}${CIP68_USER_PREFIX}${params.assetId.toLowerCase()}`;

  const { royaltyLovelace, sellerProceedsLovelace } = computeResalePayouts(
    params.askPriceLovelace,
    params.ticket.extra.royaltyBps,
  );

  const nextDatum: TicketRefData = {
    ...params.ticket,
    extra: {
      ...params.ticket.extra,
      authorizedHolderPkh: params.buyerPkh.toLowerCase(),
      status: "active",
      askPriceLovelace: undefined,
    },
  };

  const sellerBech32 = serializeAddressObj(pubKeyAddress(params.sellerPkh.toLowerCase()), 0);
  const organizerBech32 = serializeAddressObj(pubKeyAddress(params.ticket.extra.organizerPkh.toLowerCase()), 0);

  const continuing = inlineAssetOutput(scriptAddress, unit100, encodeTicketRefDatum(nextDatum),
    getOutputMinLovelace, BigInt(params.refUtxoLovelace));
  const builder = new MeshTxBuilder({ network: "preprod" })
    .spendingPlutusScriptV3()
    .txIn(
      params.refUtxoTxHash,
      params.refUtxoIndex,
      [
        { unit: "lovelace", quantity: params.refUtxoLovelace },
        { unit: unit100, quantity: "1" },
        { unit: unit222, quantity: "1" },
      ],
      scriptAddress,
      0,
    )
    .txInScript(scriptCbor)
    .txInInlineDatumPresent()
    .txInRedeemerValue(encodeBuyResaleRedeemer(params.buyerPkh), "JSON")
    .txOut(scriptAddress, continuing.amount)
    .txOutInlineDatumValue(continuing.datum.data.content, "JSON")
    .txOut(changeAddress, [
      { unit: "lovelace", quantity: String(MIN_SCRIPT_LOVELACE) },
      { unit: unit222, quantity: "1" },
    ])
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .requiredSignerHash(params.buyerPkh.toLowerCase())
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos.filter((utxo) =>
      utxo.input.txHash !== collateral.input.txHash || utxo.input.outputIndex !== collateral.input.outputIndex));

  if (params.sellerPkh.toLowerCase() === params.ticket.extra.organizerPkh.toLowerCase()) {
    builder.txOut(organizerBech32, [{ unit: "lovelace", quantity: String(params.askPriceLovelace) }]);
  } else {
    builder.txOut(sellerBech32, [{ unit: "lovelace", quantity: String(sellerProceedsLovelace) }]);
    if (royaltyLovelace > 0) {
      builder.txOut(organizerBech32, [{ unit: "lovelace", quantity: String(royaltyLovelace) }]);
    }
  }

  const unsignedTx = await builder.complete();
  params.onSignatureRequested();
  const signedTx = await wallet.signTx(unsignedTx, false);
  const txHash = resolveTxHash(unsignedTx);
  if (resolveTxHash(signedTx) !== txHash) throw new Error("The wallet changed the transaction body.");
  params.beforeSubmit({ txHash, assetId: params.assetId });
  return params.submitViaBackend(signedTx);
}
