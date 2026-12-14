"use client";

import { ExternalLink, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { getCardanoTxStatusApi, submitCardanoTxApi } from "@/lib/api";
import { trackEscrowChange } from "@/lib/cardano/live-purchase";
import { listPreprodTicketTx } from "@/lib/cardano/tx-builders";
import { computeResalePayouts } from "@sdk/cardano/datum.ts";
import { LOVELACE_PER_ADA, maxResaleLkr, type EventItem, type Pass } from "@/lib/data";
import { useStore } from "@/lib/store";
import { Badge, Button, Modal, Price, RulesStrip } from "./ui";

export function ResellModal({
  pass,
  event,
  onClose,
  onListed,
}: {
  pass: Pass | null;
  event: EventItem | null;
  onClose: () => void;
  onListed: () => void;
}) {
  const { cardanoConfig, wallet, apiOnline, syncChainState } = useStore();
  const rate = cardanoConfig?.referenceRateLkrPerAda || 200;
  const faceLkr = event?.tiers.find((t) => t.id === pass?.tierId)?.priceLkr ?? 1200;
  const minLkr = Math.max(400, Math.round(faceLkr * 0.5));
  const terms = pass?.chainTicket?.extra;
  const capLkr = terms
    ? Math.floor(terms.faceValueLovelace * terms.maxResaleBps / 10_000 * rate / LOVELACE_PER_ADA)
    : maxResaleLkr(faceLkr, event?.rules.capPct ?? 105);
  const [priceLkr, setPriceLkr] = useState(capLkr);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastTxUrl, setLastTxUrl] = useState<string | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPriceLkr(capLkr);
    setErrorMsg(null);
    setLastTxUrl(null);
  }, [pass, capLkr]);

  if (!pass || !event) return null;

  const royaltyBps = pass.chainTicket?.extra.royaltyBps ?? event.rules.royaltyPct * 100;
  const askLovelace = Math.max(2_000_000, Math.round((priceLkr / rate) * LOVELACE_PER_ADA));
  const { royaltyLovelace, sellerProceedsLovelace } = computeResalePayouts(askLovelace, royaltyBps);
  const royaltyLkr = Math.round((royaltyLovelace / LOVELACE_PER_ADA) * rate);
  const netLkr = Math.round((sellerProceedsLovelace / LOVELACE_PER_ADA) * rate);
  const minFloorApplied = royaltyBps > 0 && royaltyLovelace === 1_000_000 && Math.floor((askLovelace * royaltyBps) / 10_000) < 1_000_000;

  const submit = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (
        apiOnline &&
        cardanoConfig?.enabled &&
        cardanoConfig.relayerPkh && cardanoConfig.policyId &&
        wallet?.isLive &&
        !wallet.wrongNetwork &&
        pass.assetId &&
        pass.refUtxoTxHash &&
        pass.refUtxoIndex !== undefined && pass.refUtxoLovelace &&
        pass.chainTicket
      ) {
        const { assetId, refUtxoTxHash, refUtxoIndex, refUtxoLovelace, chainTicket } = pass;
        const { relayerPkh, destinationGenesisHash, policyId, explorerBaseUrl } = cardanoConfig;
        await trackEscrowChange({
          eventId: pass.eventId, tierId: pass.tierId, buyerPkh: wallet.pkh, policyId, destinationGenesisHash,
          escrow: "list", resaleAssetId: assetId,
        }, beforeSubmit => listPreprodTicketTx({
          walletId: wallet.id, relayerPkh, destinationGenesisHash, assetId, refUtxoTxHash, refUtxoIndex, refUtxoLovelace,
          ticket: chainTicket, askPriceLovelace: askLovelace, holderPkh: wallet.pkh, beforeSubmit,
          submitViaBackend: submitCardanoTxApi,
        }), getCardanoTxStatusApi, hash => setLastTxUrl(`${explorerBaseUrl}/tx/${hash}`));
        await syncChainState(event.id);
      } else {
        throw new Error("Reconnect the holder wallet and refresh the current Preprod ticket.");
      }
      onListed();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not list ticket for resale.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={!!pass} onClose={onClose} title="List ticket for resale">
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="type-section">{event.title}</p>
            <p className="type-micro mt-1 text-ink-secondary">
              {pass.tierName} · #{pass.id}
            </p>
          </div>
          <Badge tone="amber">Cap {event.rules.capPct}%</Badge>
        </div>

        <RulesStrip
          limit={event.rules.limit}
          limitUnit={event.rules.limitUnit}
          capPct={event.rules.capPct}
          royaltyPct={event.rules.royaltyPct}
        />

        <div className="flex flex-col gap-3 rounded-control border border-subtle bg-canvas p-4">
          <div className="flex items-baseline justify-between">
            <span className="type-body font-medium">Listing price</span>
            <Price lkr={priceLkr} stacked className="items-end" primaryClassName="text-[18px] font-bold" />
          </div>
          <input
            type="range"
            aria-label="Resale price"
            min={minLkr}
            max={capLkr}
            step={1}
            disabled={submitting}
            value={priceLkr}
            onChange={(e) => setPriceLkr(Number(e.target.value))}
            className="w-full accent-accent-orange"
          />
          <div className="type-mono-micro flex justify-between text-ink-muted">
            <span>Min Rs. {minLkr}</span>
            <span>Max Rs. {capLkr}</span>
          </div>
        </div>

        <dl className="flex flex-col gap-2 border-y border-subtle py-3 text-[13px]">
          <div className="flex items-baseline justify-between">
            <dt className="type-body text-ink-secondary">
              Organizer royalty ({event.rules.royaltyPct}%{minFloorApplied ? " · 1 tADA min floor" : ""})
            </dt>
            <dd>
              <Price lkr={royaltyLkr} />
            </dd>
          </div>
          <div className="flex items-baseline justify-between">
            <dt className="type-body font-medium text-ink-primary">You receive on sale</dt>
            <dd>
              <Price lkr={netLkr} primaryClassName="font-bold" />
            </dd>
          </div>
        </dl>

        <p className="type-body text-[13px] text-ink-secondary">
          You can’t use this ticket for entry while it’s listed for resale.
        </p>

        {lastTxUrl && (
          <a
            href={lastTxUrl}
            target="_blank"
            rel="noreferrer"
            className="type-data flex items-center gap-2 text-accent-blue hover:underline"
          >
            View escrow listing tx <ExternalLink size={14} />
          </a>
        )}

        {errorMsg && (
          <div role="alert" className="flex items-start gap-2 rounded-control border border-status-red bg-canvas p-3 text-status-red">
            <TriangleAlert size={16} className="mt-0.5 shrink-0" />
            <span className="type-body text-[13px]">{errorMsg}</span>
          </div>
        )}

        <div className="flex gap-2">
          <Button variant="outline" onClick={onClose} className="flex-1" disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} className="flex-1" disabled={submitting}>
            {submitting && <LoaderCircle size={15} className="animate-spin" />}
            List on resale
          </Button>
        </div>
      </div>
    </Modal>
  );
}
