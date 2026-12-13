import { CARDANO_PREPROD_CONFIRMATION_DEPTH } from '../../../../packages/shared-types/cardano.ts';
import type { RedemptionBinding } from '../ticket-redemption.ts';
import { requireCanonicalOutput, type CardanoChainPoint, type CardanoRedemptionEvidenceReader,
  type CardanoTransactionEffects, type CardanoTransactionInfo } from './blockfrost-evidence.ts';
import type { FoundCardanoTicket } from './ownership-provider.ts';
import type { StoredRedemption } from './redemption-store.ts';
import { outRef, outRefKey, redeemedTicketDatum, sameDatum, sameValue } from './redemption-transaction.ts';
import { CIP68_REF_PREFIX, CIP68_USER_PREFIX } from '../../../../packages/sdk/cardano/blueprint.ts';

type Value = CardanoTransactionEffects['outputs'][number]['amount'];
const carries = (amount: Value, unit: string) => amount.filter((asset) => asset.unit === unit).length === 1 &&
  amount.some((asset) => asset.unit === unit && asset.quantity === '1');

export const transactionEvidence = (info: CardanoTransactionInfo) =>
  ({ transactionId: info.hash, blockHeight: info.block_height, blockHash: info.block });
export const hasConfirmationDepth = (tip: CardanoChainPoint, blockHeight: number) =>
  tip.height - blockHeight + 1 >= CARDANO_PREPROD_CONFIRMATION_DEPTH;

export function matchesPreparedEffects(info: CardanoTransactionInfo, effects: CardanoTransactionEffects,
  binding: RedemptionBinding, stored: StoredRedemption) {
  if (info.hash !== stored.transactionId || !info.valid_contract || info.asset_mint_or_burn_count !== 0 ||
      effects.hash !== info.hash || info.block_height <= stored.preparationPoint.blockHeight) return false;
  const userUnit = binding.ticket.policyId + binding.ticket.assetNameHex;
  const referenceUnit = binding.ticket.policyId + CIP68_REF_PREFIX + binding.ticket.assetNameHex.slice(CIP68_USER_PREFIX.length);
  const spending = effects.inputs.filter((input) => !input.collateral && !input.reference);
  const references = effects.inputs.filter((input) => !input.collateral && input.reference === true);
  const spent = spending.find((input) => outRefKey(outRef(input)) === outRefKey(stored.referenceInput));
  const user = references[0];
  const expectedInputs = [stored.referenceInput, ...stored.feeInputs].map(outRefKey);
  const actualInputs = new Set(spending.map((input) => outRefKey(outRef(input))));
  if (spending.length !== expectedInputs.length || actualInputs.size !== expectedInputs.length ||
      expectedInputs.some((key) => !actualInputs.has(key)) ||
      !spent?.inline_datum || spent.address !== stored.scriptAddress || !sameValue(spent.amount, stored.referenceAmount) ||
      !carries(spent.amount, referenceUnit) || !sameDatum(redeemedTicketDatum(spent.inline_datum), stored.redeemedDatum) ||
      references.length !== 1 || outRefKey(outRef(user)) !== outRefKey(stored.userInput) ||
      user.address !== stored.userAddress || !carries(user.amount, userUnit) ||
      spending.some((input) => input.amount.some(({ unit }) => unit === userUnit))) return false;
  const outputs = effects.outputs.filter((output) => !output.collateral);
  const continuing = outputs.filter((output) => output.amount.some(({ unit }) => unit === referenceUnit));
  return continuing.length === 1 && continuing[0].address === stored.scriptAddress && !!continuing[0].inline_datum &&
    sameDatum(continuing[0].inline_datum, stored.redeemedDatum) && sameValue(continuing[0].amount, stored.referenceAmount) &&
    outputs.every((output) => output.amount.every(({ unit }) => unit !== userUnit));
}

export async function externalRedemptionEvidence(reader: CardanoRedemptionEvidenceReader, ticket: FoundCardanoTicket,
  tip: CardanoChainPoint, signal: AbortSignal) {
  const current = ticket.referenceOutput;
  const transaction = await reader.transaction(current.tx_hash, signal);
  if (!transaction?.valid_contract || transaction.asset_mint_or_burn_count !== 0 ||
      transaction.block !== current.block || transaction.block_height !== current.block_height ||
      transaction.block_time !== current.block_time || !hasConfirmationDepth(tip, transaction.block_height)) return;
  await requireCanonicalOutput(reader, transaction, tip, signal);
  const effects = await reader.transactionEffects(transaction.hash, signal);
  const spent = effects.inputs.filter((input) => !input.collateral && !input.reference && carries(input.amount, ticket.referenceUnit));
  const continuing = effects.outputs.filter((output) => !output.collateral && carries(output.amount, ticket.referenceUnit));
  if (effects.hash !== transaction.hash || spent.length !== 1 || continuing.length !== 1 ||
      spent[0].address !== current.address || !spent[0].inline_datum ||
      continuing[0].address !== current.address || continuing[0].output_index !== current.output_index ||
      !continuing[0].inline_datum || !current.inline_datum ||
      !sameDatum(continuing[0].inline_datum, current.inline_datum) ||
      !sameDatum(redeemedTicketDatum(spent[0].inline_datum), current.inline_datum)) return;
  return transactionEvidence(transaction);
}
