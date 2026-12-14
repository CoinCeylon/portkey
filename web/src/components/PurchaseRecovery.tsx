"use client";

import { useEffect, useState } from "react";
import { getCardanoTxStatusApi } from "@/lib/api";
import { clearPendingPurchase, observeTrackedPurchase, walletPendingPurchases, type PendingPurchase, type PurchaseScope } from "@/lib/cardano/live-purchase";
import { useStore } from "@/lib/store";
import { Button } from "./ui";

type Route = Pick<PurchaseScope, "destinationGenesisHash" | "policyId" | "buyerPkh">;

export function PurchaseRecovery() {
  const { wallet, cardanoConfig } = useStore();
  const policyId = cardanoConfig?.policyId;
  const buyerPkh = wallet?.pkh;
  if (!wallet?.isLive || wallet.wrongNetwork || !buyerPkh || !policyId || !cardanoConfig) return null;
  const route = { policyId, buyerPkh, destinationGenesisHash: cardanoConfig.destinationGenesisHash };
  return <PendingPurchases key={JSON.stringify(route)} route={route} />;
}

function PendingPurchases({ route }: { route: Route }) {
  const { syncChainState, getEvent } = useStore();
  const [records, setRecords] = useState<PendingPurchase[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const { policyId, buyerPkh, destinationGenesisHash } = route;

  useEffect(() => {
    function load() {
      try { setRecords(walletPendingPurchases(window.localStorage, { policyId, buyerPkh, destinationGenesisHash })); }
      catch { setMessage("Purchase recovery storage is unavailable."); }
    }
    const timer = window.setTimeout(load, 0);
    window.addEventListener("storage", load);
    window.addEventListener("portkey:pending-escrow", load);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("storage", load);
      window.removeEventListener("portkey:pending-escrow", load);
    };
  }, [policyId, buyerPkh, destinationGenesisHash]);

  async function check(record: PendingPurchase) {
    setBusy(true);
    setMessage("");
    try {
      const result = await observeTrackedPurchase(record, getCardanoTxStatusApi);
      if (result.state === "confirmed" || result.state === "failed") {
        clearPendingPurchase(window.localStorage, record);
        setRecords((previous) => previous.filter((row) => row.txHash !== record.txHash));
        if (result.state === "confirmed") {
          setMessage("Transaction confirmed. Updating your passes from Cardano.");
        } else setMessage("Cardano recorded a failed transaction. Check your wallet before retrying.");
        await syncChainState(record.eventId);
      } else if (result.state === "awaiting_confirmation" && record.acknowledged) {
        setMessage("The transaction is awaiting Cardano confirmation.");
      } else setMessage("Confirmation is unavailable. The saved transaction can be checked again.");
    } catch {
      setMessage("The saved purchase could not be updated. Check browser storage and retry.");
    } finally {
      setBusy(false);
    }
  }

  if (!records.length && !message) return null;
  return (
    <section className="mt-5 flex flex-col gap-3 rounded-control border border-subtle bg-surface p-4">
      {records.length > 0 && <h2 className="type-section">Pending Cardano transactions</h2>}
      {records.map((record) => (
        <div key={record.txHash} className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="type-body">{getEvent(record.eventId)?.title ?? "Cardano ticket"} · {record.escrow === "list" ? "Listing" : record.escrow === "delist" ? "Delisting" : record.resaleAssetId ? "Resale" : "Mint"}</p>
            <p className="type-data break-all text-[12px] text-ink-muted" title={record.txHash}>{record.txHash}</p>
          </div>
          <Button variant="outline" disabled={busy} onClick={() => void check(record)}>Check confirmation</Button>
        </div>
      ))}
      {message && <p role="status" className="type-body text-ink-secondary">{message}</p>}
    </section>
  );
}
