import { z } from 'zod';
import { BLOCKFROST_PREPROD_URL, requireApprovedPreprodProvider, requirePreprodNetwork } from './config.ts';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const unsigned = z.int().nonnegative();
const quantity = z.string().regex(/^[1-9][0-9]{0,19}$/);
const pointSchema = z.object({ height: unsigned, hash, time: unsigned });
const outputSchema = z.object({
  address: z.string().min(1).max(200),
  tx_hash: hash,
  output_index: unsigned,
  amount: z.array(z.object({ unit: z.string().regex(/^(?:lovelace|[0-9a-f]{56}(?:[0-9a-f]{2}){0,32})$/), quantity })).min(1),
  block: hash,
  block_height: unsigned,
  block_time: unsigned,
  inline_datum: z.string().max(32_768).regex(/^(?:[0-9a-f]{2})+$/).nullable(),
});
const missingSchema = z.object({ status_code: z.literal(404), error: z.literal('Not Found'), message: z.string() });
export type CardanoChainPoint = z.infer<typeof pointSchema>;
export type CardanoAssetOutput = z.infer<typeof outputSchema>;

export interface CardanoEvidenceReader {
  assertPreprod(signal: AbortSignal): Promise<void>;
  tip(signal: AbortSignal): Promise<CardanoChainPoint>;
  blockAt(height: number, signal: AbortSignal): Promise<CardanoChainPoint>;
  assetUtxos(unit: string, signal: AbortSignal): Promise<CardanoAssetOutput[]>;
  assetExists(unit: string, signal: AbortSignal): Promise<boolean>;
}

export function createBlockfrostEvidence(projectId: string, request = fetch): CardanoEvidenceReader {
  requireApprovedPreprodProvider(projectId, null);

  async function get(path: string, signal: AbortSignal, allowMissing = false): Promise<unknown> {
    const response = await request(`${BLOCKFROST_PREPROD_URL}/${path}`, {
      method: 'GET', headers: { project_id: projectId, Accept: 'application/json' },
      redirect: 'error', cache: 'no-store', signal,
    });
    if (allowMissing && response.status === 404 && missingSchema.safeParse(await response.json()).success) return undefined;
    if (response.status !== 200) throw new Error('Blockfrost evidence unavailable');
    return response.json();
  }

  return {
    async assertPreprod(signal) { requirePreprodNetwork(await get('genesis', signal)); },
    async tip(signal) { return pointSchema.parse(await get('blocks/latest', signal)); },
    async blockAt(height, signal) { return pointSchema.parse(await get(`blocks/${height}`, signal)); },
    async assetUtxos(unit, signal) {
      const response = await get(`assets/${unit}/utxos?count=2&page=1`, signal, true);
      return response === undefined ? [] : z.array(outputSchema).max(2).parse(response);
    },
    async assetExists(unit, signal) {
      const response = await get(`assets/${unit}`, signal, true);
      if (response === undefined) return false;
      z.object({ asset: z.literal(unit), quantity: z.string().regex(/^[0-9]+$/) }).parse(response);
      return true;
    },
  };
}

function freshTip(point: CardanoChainPoint, now: number) {
  const elapsed = now - point.time * 1000;
  if (!Number.isSafeInteger(point.time * 1000) || elapsed < -5_000 || elapsed > 120_000) {
    throw new Error('Cardano provider chain tip is stale');
  }
}

/** The trusted indexer must serve UTxOs from its reported tip. Never merge different tip views. */
export async function readStableCardano<T>(reader: CardanoEvidenceReader, signal: AbortSignal, now: () => number,
  read: (tip: CardanoChainPoint) => Promise<T>) {
  await reader.assertPreprod(signal);
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    const first = await reader.tip(signal);
    freshTip(first, now());
    const result = await read(first);
    const last = await reader.tip(signal);
    signal.throwIfAborted();
    freshTip(last, now());
    if (first.hash === last.hash && first.height === last.height && first.time === last.time) {
      return { result, tip: last, observedAtUnixMs: now() };
    }
  }
  throw new Error('Cardano tip changed during read');
}

export async function requireCanonicalOutput(reader: CardanoEvidenceReader, output: CardanoAssetOutput,
  tip: CardanoChainPoint, signal: AbortSignal) {
  if (output.block_height > tip.height || output.block_time > tip.time) throw new Error('Cardano output is ahead of the indexed tip');
  const block = output.block_height === tip.height ? tip : await reader.blockAt(output.block_height, signal);
  if (block.height !== output.block_height || block.hash !== output.block || block.time !== output.block_time) {
    throw new Error('Cardano output is not at the canonical point');
  }
}

/** With a two-row limit, a full page already makes a singleton decision impossible. */
export function singletonAsset(outputs: CardanoAssetOutput[], unit: string) {
  if (outputs.length === 0) return null;
  if (outputs.length !== 1 || outputs[0].amount.filter((asset) => asset.unit === unit).length !== 1 ||
      !outputs[0].amount.some((asset) => asset.unit === unit && asset.quantity === '1') ||
      new Set(outputs[0].amount.map((asset) => asset.unit)).size !== outputs[0].amount.length) {
    throw new Error('Cardano asset is not uniquely held');
  }
  return outputs[0];
}
