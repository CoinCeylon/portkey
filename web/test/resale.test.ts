import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserWallet, applyParamsToScript, cst, pubKeyAddress, resolveScriptHash, serializeAddressObj } from "@meshsdk/core";
import { CARDANO_PREPROD_GENESIS_HASH, PORTKEY_TICKET_COMPILED_CODE } from "../../packages/sdk/cardano/blueprint.ts";
import type { TicketRefData } from "../../packages/shared-types/cardano.ts";
import { buyPreprodResaleTx, delistPreprodTicketTx, listPreprodTicketTx } from "../src/lib/cardano/tx-builders.ts";

test("Mesh funds escrow, preserves real reference values and pays royalties without signing or broadcasting", async (t) => {
  const holderPkh = "51".repeat(28);
  const buyerPkh = "61".repeat(28);
  const organizerPkh = "32".repeat(28);
  const organizerAddressHex = "00" + organizerPkh + "63".repeat(28);
  const relayerPkh = "45".repeat(28);
  const assetId = "74".repeat(28);
  const destinationGenesisHash = CARDANO_PREPROD_GENESIS_HASH;
  const script = applyParamsToScript(PORTKEY_TICKET_COMPILED_CODE,
    [{ bytes: relayerPkh }, { bytes: destinationGenesisHash }], "JSON");
  const policy = resolveScriptHash(script, "V3");
  const unit222 = policy + "000de140" + assetId;
  const unit100 = policy + "000643b0" + assetId;
  const address = (pkh: string) => serializeAddressObj(pubKeyAddress(pkh), 0);
  const ticket: TicketRefData = {
    name: "UniHack 2026 · General", version: 1, extra: {
      eventId: "a18cf5b5-3a7d-4006-a09f-e66174cec635", tierId: "3ad14f3f-4ce3-4639-8776-16495fe1ce42",
      faceValueLovelace: 5_000_000, maxResaleBps: 10500, royaltyBps: 500, organizerPkh,
      authorizedHolderPkh: holderPkh, status: "active", studentOnly: false,
    },
  };
  let pkh = holderPkh;
  let escrow = false;
  const utxo = (byte: string, quantity: string, token = false) => ({
    input: { txHash: byte.repeat(32), outputIndex: 0 },
    output: { address: address(pkh), amount: [{ unit: "lovelace", quantity }, ...(token ? [{ unit: unit222, quantity: "1" }] : [])] },
  });
  const built: cst.Transaction[] = [];
  const forbidden = async () => assert.fail("unexpected broadcast");
  let spendable = () => [utxo("43", "25000000", !escrow), utxo("50", "5000000")];
  t.mock.method(BrowserWallet, "enable", async () => ({
    getNetworkId: async () => 0, getChangeAddress: async () => address(pkh),
    getUtxos: async () => spendable(),
    getCollateral: async () => [utxo("50", "5000000")], submitTx: forbidden,
    signTx: async (unsigned: string) => {
      built.push(cst.Transaction.fromCbor(cst.HexBlob(unsigned)));
      throw new Error("stop before signing");
    },
  }));
  const args = { walletId: "lace" as const, relayerPkh, destinationGenesisHash, assetId, refUtxoTxHash: "30".repeat(32),
    refUtxoIndex: 0, refUtxoLovelace: "2000000", ticket, askPriceLovelace: 5_100_000, holderPkh, beforeSubmit: () => assert.fail("no signing"), submitViaBackend: forbidden };
  const inspect = (index: number) => {
    const body = built[index].body();
    assert.equal(body.outputs().reduce((sum, out) => sum + out.amount().coin(), body.fee()), 25_000_000n + BigInt(args.refUtxoLovelace));
    const ref = body.outputs().find(out => out.amount().multiasset()?.get(cst.AssetId(unit100)) === 1n);
    assert.ok(ref);
    return ref.amount();
  };
  await assert.rejects(listPreprodTicketTx({ ...args, ticket: { ...ticket, extra: { ...ticket.extra, studentOnly: true } } }), /unavailable/);
  await assert.rejects(listPreprodTicketTx({ ...args, askPriceLovelace: 5_250_001 }), /resale price range/);
  await assert.rejects(listPreprodTicketTx(args), /stop before signing/);
  const locked = inspect(0);
  assert.ok(locked.coin() > 2_000_000n);
  assert.equal(locked.multiasset()?.get(cst.AssetId(unit222)), 1n);
  await t.test("listing rechecks a delayed wallet once and locks only the selected pass", async (subtest) => {
    const original = spendable;
    subtest.after(() => { spendable = original; });
    // Leave too little for fees and minimum change, so the separate ADA input is required.
    const general = utxo("30", "1500000", true);
    general.input.outputIndex = 2;
    const change = utxo("30", "5000000");
    change.input.outputIndex = 4;
    const other = utxo("52", "2000000");
    other.output.amount.push({ unit: policy + "000de140" + "77".repeat(28), quantity: "1" });
    const available = [other, change, utxo("50", "5000000")];
    let reads = 0;
    spendable = () => ++reads === 1 ? available : [...available, general];
    await assert.rejects(listPreprodTicketTx({ ...args, refUtxoIndex: 1 }), /stop before signing/);
    assert.equal(reads, 2);
    const body = built.pop()!.body();
    assert.deepEqual(body.inputs().values().map(i => [i.transactionId(), Number(i.index())]),
      [1, 2, 4].map(index => [args.refUtxoTxHash, index]));
    assert.equal(body.collateral()?.values()[0].transactionId(), "50".repeat(32));
    assert.ok(body.outputs().some(out => out.amount().multiasset()?.get(cst.AssetId(unit100)) === 1n &&
      out.amount().multiasset()?.get(cst.AssetId(unit222)) === 1n));

    reads = 0;
    spendable = () => { reads++; return available; };
    await assert.rejects(listPreprodTicketTx(args), /sync.*Preprod.*Passes/);
    assert.equal(reads, 2);
    spendable = () => [...available, general, utxo("53", "2000000", true)];
    await assert.rejects(listPreprodTicketTx(args), /Could not verify/);
    general.output.address = address(buyerPkh);
    spendable = () => [...available, general];
    await assert.rejects(listPreprodTicketTx(args), /Could not verify/);
    assert.equal(built.length, 1, "no signature requested for missing, duplicated or wrong-owner tokens");
  });
  args.refUtxoLovelace = locked.coin().toString();
  ticket.extra.status = "listed";
  ticket.extra.askPriceLovelace = args.askPriceLovelace;
  escrow = true;
  await assert.rejects(delistPreprodTicketTx(args), /stop before signing/);
  assert.equal(inspect(1).coin(), locked.coin());
  pkh = buyerPkh;
  await assert.rejects(delistPreprodTicketTx(args), /holder/);
  await assert.rejects(buyPreprodResaleTx({ ...args, organizerAddressHex, buyerPkh, sellerPkh: holderPkh, requirePreprodCollateral: async () => {},
    onSignatureRequested: () => {}, beforeSubmit: () => assert.fail("no submission") }), /stop before signing/);
  assert.equal(inspect(2).coin(), locked.coin());
  const payout = (recipient: string) => built[2].body().outputs().find(out => out.address().toBech32() === address(recipient))?.amount().coin();
  assert.equal(payout(organizerPkh), undefined);
  assert.equal(built[2].body().outputs().find(out => out.address().toBytes() === organizerAddressHex)?.amount().coin(), 1_000_000n);
  assert.equal(payout(holderPkh), 4_100_000n);
});
