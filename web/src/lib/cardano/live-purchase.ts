import { CARDANO_PREPROD_CONFIRMATION_DEPTH, type CardanoTransactionStatus } from "../../../../packages/shared-types/cardano.ts";
import { usesFixtureBuyer } from "../../../../packages/sdk/cardano/preview.ts";

export type PurchaseScope = {
  destinationGenesisHash: string;
  policyId: string;
  buyerPkh: string;
  eventId: string;
  tierId: string;
  resaleAssetId?: string;
  escrow?: "list" | "delist";
};

type TransactionIdentity = { txHash: string; assetId: string };
export type PendingPurchase = PurchaseScope & TransactionIdentity & { acknowledged: boolean };
type PurchaseStorage = Pick<Storage, "setItem" | "getItem" | "removeItem" | "key" | "length">;
const prefix = "portkey:pending-purchase:v1:";
const txHashPattern = /^[0-9a-f]{64}$/;
const assetPattern = /^[0-9a-f]{56}$/;

export function requireLivePurchase(input: {
  quantity: number;
  apiOnline: boolean;
  configured: boolean;
  wallet: { isLive: boolean; networkId: number; wrongNetwork: boolean; hasCollateral: boolean | null; pkh: string } | null;
}) {
  if (input.quantity !== 1) throw new Error("Cardano checkout supports exactly one ticket per transaction.");
  if (!input.wallet?.isLive) throw new Error("Connect a live Cardano Preprod wallet to buy a ticket.");
  if (input.wallet.wrongNetwork || input.wallet.networkId !== 0) throw new Error("Switch your wallet to Cardano Preprod.");
  if (!assetPattern.test(input.wallet.pkh) || /^0+$/.test(input.wallet.pkh) || usesFixtureBuyer(input.wallet.pkh)) {
    throw new Error("Reconnect a Cardano Preprod payment-key wallet.");
  }
  if (input.wallet.hasCollateral == null) throw new Error("Could not read wallet collateral. Reconnect your Preprod wallet and try again.");
  if (!input.wallet.hasCollateral) throw new Error("No separate 5 tADA collateral found. Check your Preprod account and wallet sync.");
  if (!input.apiOnline || !input.configured) throw new Error("The Cardano Preprod purchase service is unavailable. Try again later.");
}

function storageKey(scope: PurchaseScope) {
  return prefix + [
    scope.destinationGenesisHash, scope.policyId, scope.buyerPkh, scope.eventId, scope.tierId,
    scope.escrow ? `escrow:${scope.resaleAssetId}` : scope.resaleAssetId ?? "mint",
  ].join(":");
}

function decodeRecord(value: string, key: string): PendingPurchase {
  let record: PendingPurchase;
  try { record = JSON.parse(value) as PendingPurchase; }
  catch { throw new Error("The saved purchase needs recovery before another transaction can be sent."); }
  if (!record || storageKey(record) !== key || !txHashPattern.test(record.txHash) || !assetPattern.test(record.assetId) ||
      (record.escrow !== undefined && (record.escrow !== "list" && record.escrow !== "delist" ||
        record.assetId !== record.resaleAssetId)) || typeof record.acknowledged !== "boolean") {
    throw new Error("The saved purchase needs recovery before another transaction can be sent.");
  }
  return record;
}

export function readPendingPurchase(storage: PurchaseStorage, scope: PurchaseScope) {
  const key = storageKey(scope);
  const raw = storage.getItem(key);
  return raw === null ? null : decodeRecord(raw, key);
}

export function walletPendingPurchases(storage: PurchaseStorage, route: Pick<PurchaseScope, "destinationGenesisHash" | "policyId" | "buyerPkh">) {
  const walletPrefix = prefix + `${route.destinationGenesisHash}:${route.policyId}:${route.buyerPkh}:`;
  return Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key): key is string => !!key?.startsWith(walletPrefix))
    .flatMap((key) => {
      const value = storage.getItem(key);
      return value === null ? [] : [decodeRecord(value, key)];
    });
}

export function clearPendingPurchase(storage: PurchaseStorage, record: PendingPurchase) {
  if (readPendingPurchase(storage, record)?.txHash === record.txHash) storage.removeItem(storageKey(record));
}

export async function withPurchaseLock<T>(scope: PurchaseScope, run: () => Promise<T>) {
  if (!navigator.locks) throw new Error("Use a wallet browser that supports secure checkout locking.");
  return navigator.locks.request(storageKey(scope), { ifAvailable: true }, (lock) => {
    if (!lock) throw new Error("This ticket purchase is already open in another tab.");
    return run();
  });
}

/** Build and sign first. The builder must call save before its first possible broadcast. */
export async function submitTrackedPurchase(
  storage: PurchaseStorage,
  scope: PurchaseScope,
  buildAndSubmit: (save: (transaction: TransactionIdentity) => void) => Promise<{ txHash: string }>,
): Promise<PendingPurchase> {
  const prior = readPendingPurchase(storage, scope);
  if (prior && prior.escrow !== scope.escrow) throw new Error("Resolve the pending escrow transaction in Passes first.");
  if (prior) return prior;
  let saved: PendingPurchase | undefined;
  try {
    const result = await buildAndSubmit((transaction) => {
      if (saved || !txHashPattern.test(transaction.txHash) || !assetPattern.test(transaction.assetId) ||
          (scope.resaleAssetId && transaction.assetId !== scope.resaleAssetId)) {
        throw new Error("The signed Cardano transaction does not match the purchase.");
      }
      const record = { ...scope, ...transaction, acknowledged: false };
      storage.setItem(storageKey(scope), JSON.stringify(record));
      saved = record;
    });
    if (!saved) throw new Error("The Cardano purchase has no saved transaction identity.");
    if (result.txHash !== saved.txHash) return saved;
    const acknowledged = { ...saved, acknowledged: true };
    storage.setItem(storageKey(scope), JSON.stringify(acknowledged));
    return acknowledged;
  } catch (error) {
    if (saved) return saved;
    throw error;
  }
}

export type PurchaseSettlement =
  | { state: "awaiting_confirmation" | "uncertain" }
  | { state: "confirmed" | "failed"; explorerUrl: string };

export async function observeTrackedPurchase(
  purchase: Pick<PendingPurchase, "txHash">,
  read: (txHash: string, signal?: AbortSignal) => Promise<CardanoTransactionStatus>,
  signal?: AbortSignal,
): Promise<PurchaseSettlement> {
  try {
    const result = await read(purchase.txHash, signal);
    if (result.txHash !== purchase.txHash) return { state: "uncertain" };
    if (result.state === "awaiting_confirmation") return { state: result.state };
    if ((result.state === "confirmed" || result.state === "failed") &&
        result.confirmed === (result.state === "confirmed") && txHashPattern.test(result.blockHash) &&
        Number.isSafeInteger(result.blockHeight) && result.blockHeight >= 0 &&
        Number.isSafeInteger(result.confirmations) && result.confirmations >= CARDANO_PREPROD_CONFIRMATION_DEPTH &&
        new URL(result.explorerUrl).protocol === "https:") {
      return { state: result.state, explorerUrl: result.explorerUrl };
    }
  } catch {
    // An unavailable provider gives no outcome for the saved transaction.
  }
  return { state: "uncertain" };
}

export async function pollTrackedPurchase(
  purchase: Pick<PendingPurchase, "txHash">,
  read: Parameters<typeof observeTrackedPurchase>[1],
  { attempts = 12, wait = () => new Promise<void>((resolve) => setTimeout(resolve, 3_000)), onObservation }: {
    attempts?: number;
    wait?: () => Promise<void>;
    onObservation?: (status: PurchaseSettlement) => void;
  } = {},
): Promise<PurchaseSettlement> {
  let status: PurchaseSettlement = { state: "uncertain" };
  const deadline = AbortSignal.timeout(45_000);
  for (let attempt = 0; attempt < attempts && !deadline.aborted; attempt++) {
    status = await observeTrackedPurchase(purchase, read, deadline);
    onObservation?.(status);
    if (status.state === "confirmed" || status.state === "failed") return status;
    if (attempt + 1 < attempts && !deadline.aborted) await wait();
  }
  return status;
}

// A lost wallet response must leave the original hash recoverable in Passes.
// Listing and delisting share a lock for the same ticket across browser tabs.
export async function trackEscrowChange(
  scope: PurchaseScope & { escrow: "list" | "delist"; resaleAssetId: string },
  submit: (beforeSubmit: (txHash: string) => void) => Promise<{ txHash: string }>,
  read: Parameters<typeof pollTrackedPurchase>[1],
  onSaved: (txHash: string) => void,
) {
  return withPurchaseLock(scope, async () => {
    const storage = window.localStorage;
    const record = await submitTrackedPurchase(storage, scope, save =>
      submit(txHash => save({ txHash, assetId: scope.resaleAssetId })));
    onSaved(record.txHash);
    const status = await pollTrackedPurchase(record, read);
    if (status.state === "confirmed" || status.state === "failed") {
      clearPendingPurchase(storage, record);
    } else {
      window.dispatchEvent(new Event("portkey:pending-escrow"));
      throw new Error(`Escrow unconfirmed. Check ${record.txHash} in Passes before retrying.`);
    }
    if (status.state === "failed") throw new Error("Cardano recorded a failed escrow transaction.");
  });
}
