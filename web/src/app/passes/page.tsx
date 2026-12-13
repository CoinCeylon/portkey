"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { GateQrModal } from "@/components/GateQrModal";
import { PurchaseRecovery } from "@/components/PurchaseRecovery";
import { ReceiptModal } from "@/components/ReceiptModal";
import { ResellModal } from "@/components/ResellModal";
import { TicketStub } from "@/components/TicketStub";
import { EmptyState, Tabs } from "@/components/ui";
import { pollTrackedPurchase } from "@/lib/cardano/live-purchase";
import { getCardanoTxStatusApi, submitCardanoTxApi } from "@/lib/api";
import { delistPreprodTicketTx } from "@/lib/cardano/tx-builders";
import type { Pass, PassStatus } from "@/lib/data";
import { useStore } from "@/lib/store";

export default function PassesPage() {
  const { passes, session, hydrated, getEvent, wallet, apiOnline, cardanoConfig, syncChainState } = useStore();
  const [tab, setTab] = useState<PassStatus>("active");
  const [qrAssetId, setQrAssetId] = useState<string | null>(null);
  const qrPass = qrAssetId ? passes.find((pass) => pass.assetId === qrAssetId && pass.status === "active") ?? null : null;
  const [resellPass, setResellPass] = useState<Pass | null>(null);
  const [receiptPass, setReceiptPass] = useState<Pass | null>(null);
  const [delistErr, setDelistErr] = useState<string | null>(null);

  useEffect(() => {
    if (!hydrated || !wallet?.isLive || wallet.wrongNetwork) return;
    void syncChainState();
  }, [hydrated, wallet?.isLive, wallet?.wrongNetwork, wallet?.bech32Address, syncChainState]);

  const handleKeep = async (p: Pass) => {
    setDelistErr(null);
    if (
      apiOnline &&
      cardanoConfig?.enabled &&
      cardanoConfig.relayerPkh &&
      wallet?.isLive &&
      !wallet.wrongNetwork &&
      p.assetId &&
      p.refUtxoTxHash &&
      p.refUtxoIndex !== undefined && p.refUtxoLovelace &&
      p.chainTicket
    ) {
      try {
        const res = await delistPreprodTicketTx({
          walletId: wallet.id,
          relayerPkh: cardanoConfig.relayerPkh,
          destinationGenesisHash: cardanoConfig.destinationGenesisHash,
          assetId: p.assetId,
          refUtxoTxHash: p.refUtxoTxHash,
          refUtxoIndex: p.refUtxoIndex,
          refUtxoLovelace: p.refUtxoLovelace,
          ticket: p.chainTicket,
          holderPkh: wallet.pkh,
          submitViaBackend: submitCardanoTxApi,
        });
        const status = await pollTrackedPurchase(res, getCardanoTxStatusApi);
        if (status.state === "failed") throw new Error("The delisting transaction failed on Preprod.");
        if (status.state !== "confirmed") throw new Error(`Delisting unconfirmed. Check ${res.txHash} before retrying.`);
        await syncChainState(p.eventId);
        setTab("active");
        return;
      } catch (err) {
        setDelistErr(err instanceof Error ? err.message : "Could not delist ticket on Preprod.");
        return;
      }
    }
    setDelistErr("Reconnect the holder wallet and refresh the current Preprod listing.");
  };

  const visible = useMemo(() => passes.filter((p) => p.status === tab), [passes, tab]);

  if (hydrated && session && session.role !== "attendee") {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <div className="max-w-[520px]">
          <EmptyState
            title="Personal attendee account required"
            body="Organiser and gate scanner accounts don't hold personal tickets. Sign in with a separate personal Attendee account to buy or view passes."
            action={
              <Link
                href="/login?role=attendee&next=/passes"
                className="type-button inline-flex h-11 items-center justify-center whitespace-nowrap rounded-control bg-accent-orange px-4 text-center text-ink-on-bright hover:bg-accent-orange-hover md:h-10"
              >
                Switch to Attendee account
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const emptyMessage: Record<PassStatus, [string, string]> = {
    active: ["No active passes", "Tickets you buy or pull back from resale appear here."],
    listed: ["Nothing listed for resale", "You can list any active ticket up to the event's resale cap."],
    past: ["No past passes", "Redeemed tickets stay here with their receipt."],
  };

  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 pb-16 pt-8 md:px-6 md:pt-12">
      <div className="flex flex-col gap-1">
        <h1 className="type-display">Passes</h1>
        <p className="type-body text-ink-secondary">Your active tickets, resale listings, and past entry receipts.</p>
      </div>

      <PurchaseRecovery />

      <Tabs
        className="mt-6"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "active", label: "Active" },
          { id: "listed", label: "Listed" },
          { id: "past", label: "Past" },
        ]}
      />

      <div className="mt-6">
        {delistErr && (
          <p role="alert" className="type-body mb-4 rounded-control border border-status-red bg-surface px-4 py-3 text-[13px] text-status-red">
            {delistErr}
          </p>
        )}
        {visible.length === 0 ? (
          <EmptyState
            title={emptyMessage[tab][0]}
            body={emptyMessage[tab][1]}
            action={
              <Link href="/" className="type-button text-accent-blue hover:underline">
                Browse events
              </Link>
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {visible.map((p) => {
              const event = getEvent(p.eventId);
              if (!event) return null;
              return (
                <TicketStub
                  key={p.id}
                  pass={p}
                  event={event}
                  onShowQr={() => setQrAssetId(p.assetId ?? null)}
                  onResell={() => setResellPass(p)}
                  onKeep={() => {
                    void handleKeep(p);
                  }}
                  onViewReceipt={() => setReceiptPass(p)}
                />
              );
            })}
          </div>
        )}
      </div>

      <GateQrModal pass={qrPass} event={qrPass ? (getEvent(qrPass.eventId) ?? null) : null} onClose={() => setQrAssetId(null)} />
      <ResellModal
        pass={resellPass}
        event={resellPass ? (getEvent(resellPass.eventId) ?? null) : null}
        onClose={() => setResellPass(null)}
        onListed={() => setTab("listed")}
      />
      <ReceiptModal
        pass={receiptPass}
        event={receiptPass ? (getEvent(receiptPass.eventId) ?? null) : null}
        onClose={() => setReceiptPass(null)}
      />
    </div>
  );
}
