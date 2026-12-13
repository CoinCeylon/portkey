import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { BrowserWallet, cst, pubKeyAddress, serializeAddressObj, type UTxO } from "@meshsdk/core";
import { CARDANO_PREPROD_GENESIS_HASH } from "../../packages/sdk/cardano/blueprint.ts";
import { requireLivePurchase } from "../src/lib/cardano/live-purchase.ts";
import { mintPreprodTicketTx } from "../src/lib/cardano/tx-builders.ts";
import { connectCip30Wallet, readPreprodInputs, setupPreprodCollateral } from "../src/lib/cardano/wallet.ts";

const buyer = "71".repeat(28);
const address = serializeAddressObj(pubKeyAddress(buyer), 0);
const addressHex = cst.Address.fromBech32(address).toBytes();
const split = "52".repeat(32);
function output(txHash: string, index: number, quantity: string, owner = address): UTxO {
  return { input: { txHash, outputIndex: index }, output: { address: owner, amount: [{ unit: "lovelace", quantity }] } };
}
const collateral = output(split, 0, "5000000");
const funding = output(split, 1, "19663718");
const encode = (u: UTxO) => cst.toTxUnspentOutput(u).toCbor();

function lace(t: TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const unsigned: string[] = [];
  const api = {
    getNetworkId: async () => 0,
    getChangeAddress: async () => addressHex,
    getUsedAddresses: async () => [addressHex],
    getBalance: async () => new cst.Value(34_663_718n).toCbor(),
    getCollateral: async (): Promise<string[]> => [],
    getUtxos: async (): Promise<string[]> => [
      collateral, output("53".repeat(32), 0, "5000000"), output("54".repeat(32), 1, "5000000"), funding,
    ].map(encode),
    signTx: async (body: string) => { unsigned.push(body); throw new Error("stop before signing"); },
    submitTx: async () => assert.fail("no submissions"),
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { cardano: { lace: { enable: async () => api } } } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
  return { api, unsigned };
}

test("an empty collateral response still permits a Mesh student mint with a separate 5 tADA input", async t => {
  const { unsigned } = lace(t);
  const wallet = await connectCip30Wallet("lace");
  assert.equal(wallet.collateralTxHash, split);
  assert.equal(wallet.lovelace, "34663718");
  requireLivePurchase({ quantity: 1, configured: true, apiOnline: true, wallet });
  await assert.rejects(setupPreprodCollateral("lace", buyer), /already has/);
  assert.equal(unsigned.length, 0);

  const tierId = "3ad14f3f-4ce3-4639-8776-16495fe1ce42";
  const checked: string[] = [];
  await assert.rejects(mintPreprodTicketTx({
    organizerAddressHex: "60" + "16".repeat(28),
    walletId: "lace", buyerPkh: buyer, ticketName: "Student", tierId, relayerPkh: "16".repeat(28),
    destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH,
    permit: { permitId: "9a".repeat(32), signature: "20".repeat(64), expiresAtUnixMs: String(Date.now() + 120_000) },
    registryUtxo: {
      txHash: "30".repeat(32), outputIndex: 0, lovelace: "4000000", beaconUnit: "81".repeat(28) + "72656731" + "42".repeat(28),
      datum: {
        eventId: "a18cf5b5-3a7d-4006-a09f-e66174cec635", sourceGenesisHash: "c1".repeat(32),
        sourceContractAddress: "c2".repeat(32), organizerPkh: "16".repeat(28), relayVerificationKey: "c3".repeat(32),
        maxResaleBps: 10500, royaltyBps: 500, consumedPermits: [],
        tiers: [{ tierId, studentOnly: true, priceLovelace: 3_000_000, supply: 150, sold: 0 }],
      },
    },
    requirePreprodCollateral: async hash => { checked.push(hash); },
    onSignatureRequested: () => {}, beforeSubmit: () => assert.fail("no signing"),
    submitViaBackend: async () => assert.fail("no submission"),
  }), /stop before signing/);
  assert.deepEqual(checked, [split]);
  assert.equal(unsigned.length, 1);
  const body = cst.Transaction.fromCbor(cst.HexBlob(unsigned[0])).body();
  const refs = (input: cst.TransactionInput) => [input.transactionId(), Number(input.index())];
  assert.deepEqual(body.collateral()?.values().map(refs), [[split, 0]]);
  assert.deepEqual(body.inputs().values().map(refs), [["30".repeat(32), 0], [split, 1]]);
});

test("reserved and ordinary collateral work with multiple wallet addresses and exclude tokens and scripts", async t => {
  const { api } = lace(t);
  const wallet = await BrowserWallet.enable("lace");
  api.getUtxos = async () => [encode(funding)];
  api.getCollateral = async () => [encode(collateral)];
  assert.deepEqual((await readPreprodInputs(wallet)).collateral?.input, collateral.input);

  api.getCollateral = async () => [];
  const mixed = output(split, 2, "5000000");
  mixed.output.amount.push({ unit: "96".repeat(28) + "01", quantity: "1" });
  const datum = output(split, 3, "5000000");
  datum.output.dataHash = "99".repeat(32);
  api.getUtxos = async () => [funding, mixed, datum, output(split, 4, "4999999")].map(encode);
  assert.equal((await readPreprodInputs(wallet)).collateral, undefined);
  const receiver = serializeAddressObj(pubKeyAddress("81".repeat(28)), 0);
  api.getUtxos = async () => [encode(output(split, 0, "5000000", receiver)), encode(funding)];
  await assert.rejects(readPreprodInputs(wallet), /owns the collateral/);
  api.getUsedAddresses = async () => [cst.Address.fromBech32(receiver).toBytes()];
  assert.equal((await readPreprodInputs(wallet)).collateral?.output.address, receiver);
  await assert.rejects(readPreprodInputs(wallet, "83".repeat(28)), /account changed/);
  api.getNetworkId = async () => 1;
  await assert.rejects(readPreprodInputs(wallet), /Switch your wallet/);
});

test("unreadable funds cannot authorize checkout or trigger another collateral setup", async t => {
  const { api, unsigned } = lace(t);
  api.getUtxos = async () => { throw new Error("wallet unavailable"); };
  const wallet = await connectCip30Wallet("lace");
  assert.equal(wallet.hasCollateral, null);
  assert.throws(() => requireLivePurchase({ quantity: 1, configured: true, apiOnline: true, wallet }), /Could not read/);
  await assert.rejects(setupPreprodCollateral("lace", buyer), /wallet unavailable/);
  assert.equal(unsigned.length, 0);
});
