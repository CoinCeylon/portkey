import { MIN_SCRIPT_LOVELACE } from './blueprint.ts';
import type { PlutusDataJson } from './datum.ts';

type InlineAssetOutput = {
  address: string;
  amount: { unit: string; quantity: string }[];
  datum: { type: 'Inline'; data: { type: 'JSON'; content: PlutusDataJson } };
};

/** Preserve the contract floor and fund the ledger minimum for the complete inline datum. */
export function inlineAssetOutput(
  address: string, unit: string | string[], datum: PlutusDataJson,
  minimumLovelace: (output: InlineAssetOutput) => bigint,
  floor = BigInt(MIN_SCRIPT_LOVELACE),
): InlineAssetOutput {
  const coin = { unit: 'lovelace', quantity: floor.toString() };
  const units = Array.isArray(unit) ? unit : [unit];
  const output: InlineAssetOutput = {
    address, amount: [coin, ...units.map(unit => ({ unit, quantity: '1' }))], datum: { type: 'Inline', data: { type: 'JSON', content: datum } },
  };
  const minimum = minimumLovelace(output);
  if (minimum > floor) coin.quantity = minimum.toString();
  return output;
}
