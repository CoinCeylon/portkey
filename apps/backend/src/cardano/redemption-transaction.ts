import { cst, serializeData, slotToBeginUnixTime, SLOT_CONFIG_NETWORK, unixTimeToEnclosingSlot, type Asset } from '@meshsdk/core';
import { ed25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { isDeepStrictEqual } from 'node:util';
import { CIP68_REF_PREFIX, CIP68_USER_PREFIX } from '../../../../packages/sdk/cardano/blueprint.ts';
import { SPEND_REDEEM_REDEEMER } from '../../../../packages/sdk/cardano/datum.ts';
import type { RedemptionBinding } from '../ticket-redemption.ts';
import { CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript, requireMatchingRelayer, type CardanoConfig } from './config.ts';
import type { CardanoAssetOutput } from './blockfrost-evidence.ts';
import { cardanoOutputPaymentKey, type FoundCardanoTicket } from './ownership-provider.ts';
import { isPureLovelaceUtxo, selectRelayerCollateral, type BlockfrostLikeProvider, type RelayerWalletHandle } from './relayer.ts';
import { createTxBuilder } from './tx-builders.ts';

const preprod = SLOT_CONFIG_NETWORK.preprod;
const transactionLifetimeMs = 120_000;
export type OutRef = { txHash: string; outputIndex: number };
export type BuiltRedemption = {
  transactionId: string; signedTx: string; validUntilUnixMs: number;
  referenceInput: OutRef; userInput: OutRef; feeInputs: OutRef[]; collateral: OutRef;
  redeemedDatum: string; referenceAmount: Asset[]; scriptAddress: string; userAddress: string;
};

export const outRef = ({ tx_hash, output_index }: Pick<CardanoAssetOutput, 'tx_hash' | 'output_index'>): OutRef =>
  ({ txHash: tx_hash, outputIndex: output_index });
export const outRefKey = (input: OutRef) => `${input.txHash}#${input.outputIndex}`;

export function sameValue(left: Asset[], right: Asset[]) {
  const order = (values: Asset[]) => values.toSorted((a, b) => a.unit.localeCompare(b.unit));
  return isDeepStrictEqual(order(left), order(right));
}

export function sameDatum(left: string, right: string) {
  return cst.PlutusData.fromCbor(cst.HexBlob(left)).equals(cst.PlutusData.fromCbor(cst.HexBlob(right)));
}

/** Retain the actual Plutus metadata and all immutable fields, including unknown metadata keys. */
export function redeemedTicketDatum(activeDatum: string) {
  const datum = cst.PlutusData.fromCbor(cst.HexBlob(activeDatum)).asConstrPlutusData();
  const fields = datum?.getData();
  const ticket = fields?.get(2)?.asConstrPlutusData();
  const extra = ticket?.getData();
  const status = extra?.get(8)?.asConstrPlutusData();
  if (datum?.getAlternative() !== 0n || fields?.getLength() !== 3 ||
      ticket?.getAlternative() !== 0n || extra?.getLength() !== 9 ||
      status?.getAlternative() !== 0n || status.getData().getLength() !== 0) throw new Error('Expected an active TicketRef datum');
  const nextExtra = new cst.PlutusList();
  for (let i = 0; i < 8; i++) nextExtra.add(extra.get(i)!);
  nextExtra.add(cst.PlutusData.newConstrPlutusData(new cst.ConstrPlutusData(2n, new cst.PlutusList())));
  const nextFields = new cst.PlutusList();
  nextFields.add(fields.get(0)!);
  nextFields.add(fields.get(1)!);
  nextFields.add(cst.PlutusData.newConstrPlutusData(new cst.ConstrPlutusData(0n, nextExtra)));
  return cst.PlutusData.newConstrPlutusData(new cst.ConstrPlutusData(0n, nextFields)).toCbor();
}

function requireTicketBindings(config: CardanoConfig, binding: RedemptionBinding, ticket: FoundCardanoTicket) {
  const { policyId, scriptAddress } = config;
  const { assetNameHex, destinationGenesisHash } = binding.ticket;
  const userUnit = policyId + assetNameHex;
  const refUnit = policyId + CIP68_REF_PREFIX + assetNameHex.slice(CIP68_USER_PREFIX.length);
  if (!policyId || !scriptAddress || destinationGenesisHash !== CARDANO_PREPROD_GENESIS_HASH ||
      config.destinationGenesisHash !== destinationGenesisHash || binding.ticket.policyId !== policyId ||
      !/^000de140[0-9a-f]{56}$/.test(assetNameHex) || ticket.userUnit !== userUnit || ticket.referenceUnit !== refUnit ||
      ticket.status !== 'admissible' || ticket.data.status !== 'active' ||
      ticket.data.eventId !== binding.eventId || ticket.data.tierId !== binding.tierId ||
      ticket.ownerPaymentKeyHash !== binding.ownerPaymentKeyHash || ticket.data.authorizedHolderPkh !== binding.ownerPaymentKeyHash ||
      cardanoOutputPaymentKey(ticket.userOutput.address) !== binding.ownerPaymentKeyHash ||
      ticket.referenceOutput.address !== scriptAddress || !ticket.referenceOutput.inline_datum ||
      !ticket.referenceOutput.amount.some(({ unit, quantity }) => unit === refUnit && quantity === '1') ||
      !ticket.userOutput.amount.some(({ unit, quantity }) => unit === userUnit && quantity === '1') ||
      ticket.referenceOutput.amount.some(({ unit }) => unit === userUnit)) {
    throw new Error('Cardano ticket no longer matches the redemption reservation');
  }
  return { scriptAddress, activeDatum: ticket.referenceOutput.inline_datum };
}

const txRef = (input: cst.TransactionInput): OutRef => ({ txHash: input.transactionId(), outputIndex: Number(input.index()) });
const hasRef = (inputs: OutRef[], ref: OutRef) => inputs.some((input) => outRefKey(input) === outRefKey(ref));

export async function prepareRedemptionTransaction(params: {
  config: CardanoConfig; provider: BlockfrostLikeProvider; relayer: RelayerWalletHandle;
  binding: RedemptionBinding; ticket: FoundCardanoTicket; admissionEndsAt: number; now: () => number; signal: AbortSignal;
}): Promise<BuiltRedemption> {
  const { config, provider, relayer, binding, ticket, admissionEndsAt, now, signal } = params;
  signal.throwIfAborted();
  const { scriptAddress, activeDatum } = requireTicketBindings(config, binding, ticket);
  requireMatchingRelayer(config.relayerPkh, relayer.pkh);
  const derived = derivePortkeyScript(relayer.pkh, config.destinationGenesisHash);
  if (derived.scriptAddress !== scriptAddress || derived.policyId !== config.policyId || derived.scriptCbor !== config.scriptCbor) {
    throw new Error('Cardano redemption script does not match the configured route');
  }

  const referenceInput = outRef(ticket.referenceOutput);
  const userInput = outRef(ticket.userOutput);
  const walletUtxos = await relayer.getUtxos();
  signal.throwIfAborted();
  const funds = walletUtxos.filter((utxo) => utxo.output.address === relayer.address && isPureLovelaceUtxo(utxo) &&
    !hasRef([referenceInput, userInput], utxo.input));
  const collateralUtxo = selectRelayerCollateral(funds);
  const collateral = collateralUtxo.input;
  const feeCandidates = funds.filter(({ input }) => !hasRef([collateral], input));
  if (!feeCandidates.length) throw new Error('Redemption requires a separate fee UTxO and collateral');

  const time = now();
  const startSlot = unixTimeToEnclosingSlot(time, preprod);
  const endSlot = unixTimeToEnclosingSlot(Math.min(time + transactionLifetimeMs, admissionEndsAt), preprod);
  const validUntilUnixMs = slotToBeginUnixTime(endSlot, preprod);
  if (!Number.isSafeInteger(endSlot) || endSlot <= startSlot || validUntilUnixMs <= time) throw new Error('Redemption validity has expired');
  const redeemedDatum = redeemedTicketDatum(activeDatum);
  const referenceAmount = ticket.referenceOutput.amount;
  const unsignedTx = await createTxBuilder(provider)
    .spendingPlutusScriptV3()
    .txIn(referenceInput.txHash, referenceInput.outputIndex, referenceAmount, scriptAddress)
    .txInScript(derived.scriptCbor)
    .txInInlineDatumPresent()
    .txInRedeemerValue(SPEND_REDEEM_REDEEMER, 'JSON')
    .readOnlyTxInReference(userInput.txHash, userInput.outputIndex)
    .txOut(scriptAddress, referenceAmount)
    .txOutInlineDatumValue(redeemedDatum, 'CBOR')
    .txInCollateral(collateral.txHash, collateral.outputIndex, collateralUtxo.output.amount, collateralUtxo.output.address)
    .requiredSignerHash(relayer.pkh)
    .invalidBefore(startSlot)
    .invalidHereafter(endSlot)
    .changeAddress(relayer.address)
    .selectUtxosFrom(feeCandidates)
    .complete();
  signal.throwIfAborted();
  if (now() >= validUntilUnixMs) throw new Error('Redemption validity has expired');
  const signedTx = await relayer.signTx(unsignedTx, true);
  signal.throwIfAborted();
  if (now() >= validUntilUnixMs) throw new Error('Redemption validity has expired');

  const decoded = cst.Transaction.fromCbor(cst.HexBlob(signedTx));
  const body = decoded.body();
  if (body.toCbor() !== cst.Transaction.fromCbor(cst.HexBlob(unsignedTx)).body().toCbor() || !decoded.isValid()) {
    throw new Error('Relayer changed the prepared redemption transaction body');
  }
  const transactionId = decoded.getId();
  const witnesses = decoded.witnessSet();
  const relayerWitness = witnesses.vkeys()?.values().some((witness) =>
    Buffer.from(blake2b(Buffer.from(witness.vkey(), 'hex'), { dkLen: 28 })).toString('hex') === relayer.pkh &&
    ed25519.verify(Buffer.from(witness.signature(), 'hex'), Buffer.from(transactionId, 'hex'), Buffer.from(witness.vkey(), 'hex')));
  const spending = body.inputs().values().map(txRef);
  const referenceIndex = spending.findIndex((input) => outRefKey(input) === outRefKey(referenceInput));
  const feeInputs = spending.filter((input) => !hasRef([referenceInput], input));
  const references = body.referenceInputs()?.values().map(txRef);
  const collateralInputs = body.collateral()?.values().map(txRef);
  const redeemers = witnesses.redeemers()?.values();
  if (!relayerWitness || !body.toCore().requiredExtraSignatures?.includes(cst.Ed25519KeyHashHex(relayer.pkh))) {
    throw new Error('Signed redemption transaction is missing the relayer witness');
  }
  if (referenceIndex === -1 || !feeInputs.length || feeInputs.some((input) => !feeCandidates.some((utxo) => hasRef([utxo.input], input))) ||
      hasRef(spending, userInput) || hasRef(spending, collateral) ||
      references?.length !== 1 || !hasRef(references, userInput) || collateralInputs?.length !== 1 || !hasRef(collateralInputs, collateral) ||
      body.mint()?.size || Number(body.ttl()) !== endSlot || Number(body.validityStartInterval()) !== startSlot) {
    throw new Error('Signed redemption transaction has unexpected inputs, minting or validity');
  }
  if (redeemers?.length !== 1 || Number(redeemers[0].tag()) !== 0 || Number(redeemers[0].index()) !== referenceIndex ||
      !sameDatum(redeemers[0].data().toCbor(), serializeData(SPEND_REDEEM_REDEEMER, 'JSON'))) {
    throw new Error('Signed redemption transaction has an unexpected redeemer');
  }

  const outputs = body.outputs();
  const continuing = outputs.filter((output) => output.address().toBech32() === scriptAddress);
  const nextDatum = continuing[0]?.datum()?.asInlineData()?.toCbor();
  const hasUnexpectedOutput = outputs.some((output) => output.address().toBech32() !== scriptAddress &&
    (output.address().toBech32() !== relayer.address || !!output.amount().multiasset()?.size || !!output.datum() || !!output.scriptRef()));
  if (continuing.length !== 1 || !nextDatum || !sameDatum(nextDatum, redeemedDatum) || hasUnexpectedOutput ||
      !sameValue(valueOf(continuing[0]), referenceAmount) || !!continuing[0].scriptRef()) {
    throw new Error('Signed redemption transaction has an unexpected continuing output');
  }

  return {
    transactionId, signedTx, validUntilUnixMs, referenceInput, userInput, feeInputs, collateral, redeemedDatum,
    referenceAmount, scriptAddress, userAddress: ticket.userOutput.address,
  };
}

function valueOf(output: cst.TransactionOutput): Asset[] {
  const amount = output.amount();
  return [{ unit: 'lovelace', quantity: String(amount.coin()) },
    ...Array.from(amount.multiasset() ?? [], ([unit, quantity]) => ({ unit, quantity: String(quantity) }))];
}
