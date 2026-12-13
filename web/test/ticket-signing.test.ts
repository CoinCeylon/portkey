import assert from "node:assert/strict";
import { test } from "node:test";
import { cst, pubKeyAddress, serializeAddressObj, type UTxO } from "@meshsdk/core";
import { ed25519 } from "@noble/curves/ed25519.js";
import { blake2b } from "@noble/hashes/blake2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { CARDANO_PREPROD_GENESIS_HASH } from "../../packages/sdk/cardano/blueprint.ts";
import { mintPreprodTicketTx } from "../src/lib/cardano/tx-builders.ts";
import { signTicketTransaction } from "../src/lib/cardano/sign-ticket.ts";

function paymentKey() {
  const { publicKey, secretKey } = ed25519.keygen();
  const pkh = bytesToHex(blake2b(publicKey, { dkLen: 28 }));
  const address = serializeAddressObj(pubKeyAddress(pkh), 0);
  return {
    address, pkh,
    sign(hash: string): [cst.Ed25519PublicKeyHex, cst.Ed25519SignatureHex] {
      return [cst.Ed25519PublicKeyHex(bytesToHex(publicKey)),
        cst.Ed25519SignatureHex(bytesToHex(ed25519.sign(hexToBytes(hash), secretKey)))];
    },
  };
}

test("Mesh requests only wallet witnesses for a student mint and checks every payment key before submission", async t => {
  const buyer = paymentKey(), receiver = paymentKey(), reserve = paymentKey();
  const input = (address: string, outputIndex: number, quantity: string): UTxO => ({
    input: { txHash: "21".repeat(32), outputIndex }, output: { address, amount: [{ unit: "lovelace", quantity }] },
  });
  const collateral = input(reserve.address, 0, "5000000");
  const funding = input(receiver.address, 1, "30000000");
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const tierId = "3ad14f3f-4ce3-4639-8776-16495fe1ce42";
  const scriptInput = { txHash: "30".repeat(32), outputIndex: 0 };
  let signers = [buyer, receiver, reserve];
  let invalid = false;
  let unsigned = "";
  const api = {
    getNetworkId: async () => 0,
    getChangeAddress: async () => cst.Address.fromBech32(buyer.address).toBytes(),
    getUsedAddresses: async () => [receiver, reserve].map(k => cst.Address.fromBech32(k.address).toBytes()),
    getCollateral: async () => [],
    getUtxos: async () => [collateral, funding].map(u => cst.toTxUnspentOutput(u).toCbor()),
    signTx: async (tx: string, partialSign?: boolean) => {
      if (!partialSign) throw new Error("Wallet cannot sign the registry input");
      unsigned = tx;
      const id = cst.Transaction.fromCbor(cst.HexBlob(tx)).getId();
      const set = new cst.TransactionWitnessSet();
      set.setVkeys(cst.CborSet.fromCore(signers.map(k => k.sign(invalid ? "00".repeat(32) : id)), cst.VkeyWitness.fromCore));
      return set.toCbor();
    },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { cardano: { lace: { enable: async () => api } } } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });

  const steps: string[] = [];
  const base = "00" + "16".repeat(28) + "82".repeat(28);
  const mint = (organizerAddressHex = base) => mintPreprodTicketTx({
    organizerAddressHex,
    walletId: "lace", buyerPkh: buyer.pkh, ticketName: "Student", tierId, relayerPkh: "16".repeat(28),
    destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH,
    permit: { permitId: "9a".repeat(32), signature: "20".repeat(64), expiresAtUnixMs: String(Date.now() + 120_000) },
    registryUtxo: {
      ...scriptInput, lovelace: "4000000", beaconUnit: "81".repeat(28) + "72656731" + "42".repeat(28),
      datum: {
        eventId: "a18cf5b5-3a7d-4006-a09f-e66174cec635", sourceGenesisHash: "c1".repeat(32),
        sourceContractAddress: "c2".repeat(32), organizerPkh: "16".repeat(28), relayVerificationKey: "c3".repeat(32),
        maxResaleBps: 10500, royaltyBps: 500, consumedPermits: [],
        tiers: [{ tierId, studentOnly: true, priceLovelace: 3_000_000, supply: 150, sold: 0 }],
      },
    },
    requirePreprodCollateral: async hash => { assert.equal(hash, collateral.input.txHash); },
    onSignatureRequested() {},
    beforeSubmit() { steps.push("saved"); },
    submitViaBackend: async signed => {
      const tx = cst.Transaction.fromCbor(cst.HexBlob(signed));
      assert.equal(tx.getId(), cst.Transaction.fromCbor(cst.HexBlob(unsigned)).getId());
      assert.equal(tx.witnessSet().plutusV3Scripts()?.size(), 1);
      assert.equal(tx.witnessSet().redeemers()?.values().length, 2);
      assert.equal(tx.witnessSet().vkeys()?.size(), 3);
      const payments = tx.body().outputs().filter(out => out.address().toBytes() === base);
      assert.deepEqual(payments.map(out => out.amount().coin()), [3_000_000n]);
      steps.push("checked");
      return { txHash: tx.getId() };
    },
  });
  for (const invalidAddress of ["", "01" + base.slice(2), "60" + buyer.pkh, base.slice(0, 58)]) {
    await assert.rejects(mint(invalidAddress), /verified payout address/);
  }
  assert.equal(unsigned, "");
  await mint();
  assert.deepEqual(steps, ["saved", "checked"]);
  steps.length = 0;
  for (signers of [[], [receiver, reserve], [buyer, reserve], [buyer, receiver]]) {
    await assert.rejects(mint(), /didn’t sign all required/);
  }
  signers = [buyer, receiver, reserve];
  invalid = true;
  await assert.rejects(mint(), /invalid ticket signature/);
  assert.deepEqual(steps, []);

  const wallet = { signTx: async (tx: string) => {
    const changed = cst.Transaction.fromCbor(cst.HexBlob(tx));
    const body = changed.body();
    body.setFee(body.fee() + 1n);
    changed.setBody(body);
    return changed.toCbor();
  }};
  const context = { wallet, pkh: buyer.pkh, utxos: [funding], collateral };
  await assert.rejects(signTicketTransaction(unsigned, context, scriptInput), /changed the transaction body/);
  await assert.rejects(signTicketTransaction(unsigned, { ...context, utxos: [] }, scriptInput), /missing from the connected wallet/);
  await assert.rejects(signTicketTransaction(unsigned, context, funding.input), /unexpected inputs/);
});
