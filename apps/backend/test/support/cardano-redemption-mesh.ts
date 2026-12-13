import assert from 'node:assert/strict';
import { cst, DEFAULT_PROTOCOL_PARAMETERS, pubKeyAddress, serializeAddressObj, type Action, type UTxO } from '@meshsdk/core';
import { ed25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import type { CardanoAssetOutput } from '../../src/cardano/blockfrost-evidence.ts';
import type { BlockfrostLikeProvider, RelayerWalletHandle } from '../../src/cardano/relayer.ts';

const seed = blake2b(Buffer.from('Portkey public deterministic redemption test'));
const secret = seed.slice(0, 32);
const publicKey = ed25519.getPublicKey(secret);
export const pkh = Buffer.from(blake2b(publicKey, { dkLen: 28 })).toString('hex');
const relayerAddress = serializeAddressObj(pubKeyAddress(pkh), 0);
const ada = (quantity: string) => ({ unit: 'lovelace', quantity });

export function redemptionMeshFixture(referenceOutput: CardanoAssetOutput, userOutput: CardanoAssetOutput) {
  const utxo = (txHash: string, quantity: string): UTxO => ({
    input: { txHash: txHash.repeat(32), outputIndex: 0 }, output: { address: relayerAddress, amount: [ada(quantity)] },
  });
  const collateral = utxo('0c', '6000000');
  const fee = utxo('0f', '30000000');
  const at = (o: CardanoAssetOutput): UTxO => ({
    input: { txHash: o.tx_hash, outputIndex: o.output_index },
    output: { address: o.address, amount: o.amount, ...(o.inline_datum ? { plutusData: o.inline_datum } : {}) },
  });
  const all = [at(referenceOutput), at(userOutput), collateral, fee];
  const counts = { submitted: 0, evaluated: 0, signed: 0 };
  const provider = {
    async fetchProtocolParameters() { return DEFAULT_PROTOCOL_PARAMETERS; },
    async fetchCostModels() { return []; },
    async fetchUTxOs(hash: string, index?: number) {
      return all.filter(({ input }) => input.txHash === hash && (index === undefined || input.outputIndex === index));
    },
    async evaluateTx(tx: string): Promise<Action[]> {
      counts.evaluated++;
      const body = cst.Transaction.fromCbor(cst.HexBlob(tx)).body();
      const index = body.inputs().values().findIndex((input) => input.transactionId() === referenceOutput.tx_hash);
      assert.ok(index >= 0);
      return [{ index, tag: 'SPEND', data: 'd87980', budget: { mem: 1_000_000, steps: 40_000_000 } }];
    },
    async submitTx() { counts.submitted++; throw new Error('Unexpected submission'); },
  } as unknown as BlockfrostLikeProvider;
  const relayer: RelayerWalletHandle = {
    address: relayerAddress, pkh, async getUtxos() { return [collateral, fee, at(userOutput)]; },
    async signTx(txHex) {
      counts.signed++;
      const tx = cst.Transaction.fromCbor(cst.HexBlob(txHex));
      const witness = tx.witnessSet();
      const signature = ed25519.sign(Buffer.from(tx.getId(), 'hex'), secret);
      witness.setVkeys(cst.CborSet.fromCore([[cst.Ed25519PublicKeyHex(Buffer.from(publicKey).toString('hex')),
        cst.Ed25519SignatureHex(Buffer.from(signature).toString('hex'))]], cst.VkeyWitness.fromCore));
      tx.setWitnessSet(witness);
      return tx.toCbor();
    },
  };
  return { provider, relayer, collateral, fee, counts };
}
