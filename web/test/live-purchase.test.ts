import assert from "node:assert/strict";
import { test } from "node:test";
import { connectCip30Wallet, organizerAddress } from "../src/lib/cardano/wallet.ts";
import type { CardanoTransactionStatus } from "../../packages/shared-types/cardano.ts";
import {
  clearPendingPurchase,
  observeTrackedPurchase,
  pollTrackedPurchase,
  readPendingPurchase,
  requireLivePurchase,
  submitTrackedPurchase,
  walletPendingPurchases,
  type PurchaseScope,
} from "../src/lib/cardano/live-purchase.ts";

const scope: PurchaseScope = {
  eventId: "481f1b08-f664-4507-bba5-35a107a7c6bf", tierId: "60a8418b-e10c-401e-a834-13fc6b77e527",
  buyerPkh: "21".repeat(28), policyId: "57".repeat(28), destinationGenesisHash: "39".repeat(32),
};
const transaction = { txHash: "63".repeat(32), assetId: "7b".repeat(28) };
const explorerUrl = `https://preprod.cexplorer.io/tx/${transaction.txHash}`;
const evidence = { ...transaction, explorerUrl, blockHeight: 101, blockHash: "aa".repeat(32), confirmations: 3 };

function storage() {
  const records = new Map<string, string>();
  return {
    get length() { return records.size; },
    key: (index: number) => Array.from(records.keys())[index] ?? null,
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => { records.set(key, value); },
    removeItem: (key: string) => { records.delete(key); },
  };
}

test("live checkout blocks preview wallets, wrong networks, missing collateral, unavailable services and multiple tickets", () => {
  const wallet = { isLive: true, networkId: 0, wrongNetwork: false, hasCollateral: true, pkh: scope.buyerPkh };
  const input = { quantity: 1, apiOnline: true, configured: true, wallet };
  assert.doesNotThrow(() => requireLivePurchase(input));
  assert.throws(() => requireLivePurchase({ ...input, quantity: 2 }), /exactly one ticket/);
  assert.throws(() => requireLivePurchase({ ...input, wallet: null }), /Connect a live/);
  assert.throws(() => requireLivePurchase({ ...input, wallet: { ...wallet, isLive: false } }), /Connect a live/);
  assert.throws(() => requireLivePurchase({ ...input, wallet: { ...wallet, networkId: 1 } }), /Switch your wallet/);
  assert.throws(() => requireLivePurchase({ ...input, wallet: { ...wallet, pkh: "" } }), /payment-key wallet/);
  for (const byte of ["00", "11", "22", "33"]) {
    assert.throws(() => requireLivePurchase({ ...input, wallet: { ...wallet, pkh: byte.repeat(28) } }), /payment-key wallet/);
  }
  assert.throws(() => requireLivePurchase({ ...input, wallet: { ...wallet, hasCollateral: false } }), /collateral/);
  assert.throws(() => requireLivePurchase({ ...input, apiOnline: false }), /service is unavailable/);
});

test("registration rejects cached and preview wallets and checks the current extension", async (t) => {
  await assert.rejects(organizerAddress(null), /live Cardano/);
  for (const id of ["lace", "eternl", "1am"] as const) {
    const preview = await connectCip30Wallet(id);
    await assert.rejects(organizerAddress(preview), /live Cardano/);
    await assert.rejects(organizerAddress({ ...preview, isLive: true }), /live Cardano/);
  }
  const addressHex = "60" + scope.buyerPkh;
  const live = { ...await connectCip30Wallet("lace"), isLive: true, pkh: scope.buyerPkh, addressHex };
  await assert.rejects(organizerAddress(live), /extension/);
  let network = 1;
  let change = "60" + "23".repeat(28);
  const api = { getNetworkId: async () => network, getChangeAddress: async () => change };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { cardano: { lace: { enable: async () => api } } } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  await assert.rejects(organizerAddress(live), /changed/);
  network = 0;
  await assert.rejects(organizerAddress(live), /changed/);
  change = addressHex;
  assert.equal(await organizerAddress(live), addressHex);
});

for (const resale of [false, true]) {
  test(`${resale ? "resale" : "mint"} records the exact signed transaction before broadcast and recovers a lost acknowledgement`, async () => {
    const savedScope = { ...scope, ...(resale ? { resaleAssetId: transaction.assetId } : {}) };
    const disk = storage();
    const result = await submitTrackedPurchase(disk, savedScope, async (remember) => {
      remember(transaction);
      assert.deepEqual(readPendingPurchase(disk, savedScope), { ...savedScope, ...transaction, acknowledged: false });
      throw new TypeError("Connection closed during submission");
    });
    assert.equal(result.acknowledged, false);
    assert.deepEqual(walletPendingPurchases(disk, scope), [result]);
    assert.deepEqual(walletPendingPurchases(disk, { ...scope, buyerPkh: "48".repeat(28) }), []);
    assert.deepEqual(await submitTrackedPurchase(disk, savedScope, async () => assert.fail("duplicate mint or resale")), result);
  });
}

test("an acknowledgement and repeated pending observations do not create confirmation", async () => {
  const disk = storage();
  const result = await submitTrackedPurchase(disk, scope, async (remember) => {
    remember(transaction);
    return transaction;
  });
  assert.equal(result.acknowledged, true);
  let checks = 0;
  const pending = await pollTrackedPurchase(result, async (hash) => {
    checks++;
    return { txHash: hash, explorerUrl, confirmed: false, state: "awaiting_confirmation" };
  }, { attempts: 3, wait: async () => {} });
  assert.deepEqual(pending, { state: "awaiting_confirmation" });
  assert.equal(checks, 3);
  assert.deepEqual(readPendingPurchase(disk, scope), result);
});

test("confirmation outage, shallow evidence and a different transaction leave the original purchase recoverable", async () => {
  const disk = storage();
  const result = await submitTrackedPurchase(disk, scope, async (remember) => {
    remember(transaction);
    return transaction;
  });
  const observations: CardanoTransactionStatus[] = [
    { ...evidence, confirmed: true, state: "confirmed", confirmations: 1 },
    { ...evidence, confirmed: true, state: "confirmed", txHash: "12".repeat(32) },
  ];
  for (const observation of observations) {
    assert.deepEqual(await observeTrackedPurchase(result, async () => observation), { state: "uncertain" });
  }
  assert.deepEqual(await pollTrackedPurchase(result, async () => { throw new Error("provider timeout"); },
    { attempts: 3, wait: async () => {} }), { state: "uncertain" });
  assert.deepEqual(readPendingPurchase(disk, scope), result);
});

test("only the expected canonical confirmation or script failure settles the saved transaction", async () => {
  for (const state of ["confirmed", "failed"] as const) {
    const disk = storage();
    const result = await submitTrackedPurchase(disk, scope, async (remember) => {
      remember(transaction);
      return transaction;
    });
    assert.deepEqual(await observeTrackedPurchase(result, async () => ({ ...evidence, state, confirmed: state === "confirmed" })),
      { state, explorerUrl });
    clearPendingPurchase(disk, { ...result, txHash: "a6".repeat(32) });
    assert.deepEqual(readPendingPurchase(disk, scope), result);
    clearPendingPurchase(disk, result);
    assert.equal(readPendingPurchase(disk, scope), null);
  }
});

test("a browser storage failure stops submission before any network side effect", async () => {
  const disk = { ...storage(), setItem: () => { throw new Error("storage disabled"); } };
  await assert.rejects(submitTrackedPurchase(disk, scope, async (remember) => {
    remember(transaction);
    assert.fail("broadcast ran without durable storage");
  }), /storage disabled/);
});

test("uncertain listing survives reload, blocks delisting and never re-signs the original listing", async () => {
  const db = storage();
  const listing = { ...scope, escrow: "list" as const, resaleAssetId: transaction.assetId };
  let sent = 0;
  const submit = async (save: (value: typeof transaction) => void) => {
    save(transaction);
    sent++;
    throw new Error("wallet acknowledgement lost");
  };
  const first = await submitTrackedPurchase(db, listing, submit);
  assert.equal(first.acknowledged, false);
  assert.equal(walletPendingPurchases(db, scope)[0]?.escrow, "list");
  assert.deepEqual(await submitTrackedPurchase(db, listing, submit), first);
  assert.equal(readPendingPurchase(db, { ...scope, resaleAssetId: transaction.assetId }), null);
  await assert.rejects(submitTrackedPurchase(db, { ...listing, escrow: "delist" }, submit), /pending escrow/);
  assert.equal(sent, 1);
  clearPendingPurchase(db, first);
  assert.equal(readPendingPurchase(db, listing), null);
});
