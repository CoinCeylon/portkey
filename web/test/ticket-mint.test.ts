import assert from "node:assert/strict";
import { test } from "node:test";
import { applyParamsToScript, cst, getOutputMinLovelace, MeshTxBuilder, pubKeyAddress, resolveScriptHash, serializeAddressObj,
  serializeData, serializePlutusScript } from "@meshsdk/core";
import { PORTKEY_TICKET_COMPILED_CODE } from "../../packages/sdk/cardano/blueprint.ts";
import { encodeEventRegistryDatum, encodeMintTicketRedeemer, SPEND_RECORD_MINT_REDEEMER } from "../../packages/sdk/cardano/datum.ts";
import { inlineAssetOutput } from "../../packages/sdk/cardano/inline-output.ts";
import { addTicketMint } from "../src/lib/cardano/ticket-mint.ts";

test("installed Mesh serializes both CIP-68 assets with one Plutus V3 mint witness and the student permit", async () => {
  const buyerPkh = "71".repeat(28);
  const genesis = "162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86";
  const script = applyParamsToScript(PORTKEY_TICKET_COMPILED_CODE, [{ bytes: "16".repeat(28) }, { bytes: genesis }], "JSON");
  const policyId = resolveScriptHash(script, "V3");
  const { address: scriptAddress } = serializePlutusScript({ code: script, version: "V3" }, undefined, 0);
  const buyer = serializeAddressObj(pubKeyAddress(buyerPkh), 0);
  const suffix = "28".repeat(28);
  const names = { refName: "000643b0" + suffix, userName: "000de140" + suffix };
  const lovelace = (quantity: string) => ({ unit: "lovelace", quantity });
  const redeemer = encodeMintTicketRedeemer({
    tierId: "3ad14f3f-4ce3-4639-8776-16495fe1ce42", buyerPkh,
    permit: { permitId: "9a".repeat(32), signature: "20".repeat(64), expiresAtUnixMs: "1800000100000" },
  });
  const beacon = policyId + "72656731" + suffix;
  const nextRegistry = encodeEventRegistryDatum({
    eventId: "a18cf5b5-3a7d-4006-a09f-e66174cec635", sourceGenesisHash: "c1".repeat(32),
    sourceContractAddress: "c2".repeat(32), organizerPkh: "16".repeat(28), relayVerificationKey: "c3".repeat(32),
    maxResaleBps: 10500, royaltyBps: 0, consumedPermits: ["9a".repeat(32)],
    tiers: [{ tierId: "3ad14f3f-4ce3-4639-8776-16495fe1ce42", studentOnly: true, priceLovelace: 5_000_000, supply: 10, sold: 1 }],
  });
  const continuing = inlineAssetOutput(scriptAddress, beacon, nextRegistry, getOutputMinLovelace);
  assert.ok(BigInt(continuing.amount[0].quantity) > 2_000_000n);
  const builder = new MeshTxBuilder({ network: "preprod" })
    .spendingPlutusScriptV3()
    .txIn("30".repeat(32), 0, [lovelace("2000000"), { unit: beacon, quantity: "1" }], scriptAddress, 0)
    .txInScript(script)
    .txInInlineDatumPresent()
    .txInRedeemerValue(SPEND_RECORD_MINT_REDEEMER, "JSON")
    .txIn("40".repeat(32), 0, [lovelace("25000000")], buyer, 0)
    .txInCollateral("50".repeat(32), 0, [lovelace("5000000")], buyer)
    .requiredSignerHash(buyerPkh)
    .invalidHereafter(143201130)
    .changeAddress(buyer);

  const unsigned = await addTicketMint(builder, policyId, script, names, redeemer)
    .txOut(scriptAddress, continuing.amount)
    .txOutInlineDatumValue(nextRegistry, "JSON")
    .txOut(scriptAddress, [lovelace("3000000"), { unit: policyId + names.refName, quantity: "1" }])
    .txOut(buyer, [lovelace("2000000"), { unit: policyId + names.userName, quantity: "1" }])
    .complete();

  const tx = cst.Transaction.fromCbor(cst.HexBlob(unsigned));
  const registry = tx.body().outputs().find((output) => output.amount().multiasset()?.get(cst.AssetId(beacon)));
  assert.ok(registry);
  assert.equal(registry.amount().coin(), BigInt(continuing.amount[0].quantity));
  const actualMint = tx.body().mint();
  assert.deepEqual(new Map(actualMint), new Map([
    [policyId + names.refName, 1n], [policyId + names.userName, 1n],
  ]));
  const witness = tx.witnessSet();
  assert.equal(witness.plutusV3Scripts()?.values().length, 1);
  const spending = witness.redeemers()?.values().filter((entry) => entry.tag() === 0) ?? [];
  const minting = witness.redeemers()?.values().filter((entry) => entry.tag() === 1) ?? [];
  assert.equal(spending.length, 1);
  assert.equal(minting.length, 1);
  assert.equal(minting[0].data().toCbor(), serializeData(redeemer, "JSON"));
});
