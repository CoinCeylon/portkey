"use client";

import { Check, ExternalLink, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ApiClientError,
  cosignStudentResaleApi,
  getCardanoRegistryApi,
  getCardanoResalesApi,
  getCardanoTxStatusApi,
  getEventChainRegistrationApi,
  getPurchaseReadinessApi,
  submitCardanoTxApi,
} from "@/lib/api";
import {
  clearPendingPurchase,
  observeTrackedPurchase,
  pollTrackedPurchase,
  readPendingPurchase,
  requireLivePurchase,
  submitTrackedPurchase,
  withPurchaseLock,
  type PendingPurchase,
  type PurchaseScope,
} from "@/lib/cardano/live-purchase";
import { obtainPurchaseAuthorization } from "@/lib/cardano/purchase-authorization";
import { confirmedStudentCredential, publicStudentValue, requireStudentPurchaseSource } from "@/lib/cardano/student-purchase";
import { buyPreprodResaleTx, mintPreprodTicketTx } from "@/lib/cardano/tx-builders";
import { signCip30Data } from "@/lib/cardano/wallet";
import { NETWORK_FEE_ADA, type Listing } from "@/lib/data";
import { formatAda } from "@/lib/format";
import { useStore } from "@/lib/store";
import { Button, Modal, Price } from "./ui";

export type CheckoutItem = {
  eventId: string;
  eventTitle: string;
  tierId: string;
  tierName: string;
  qty: number;
  studentOnly: boolean;
  unitLkr: number;
  unitLovelace?: number;
  listingId?: string;
  listing?: Listing;
  royaltyPct: number;
};

const phaseLabels = {
  ready: "Ready to check the purchase",
  checking: "Checking wallet and ticket availability",
  permit: "Waiting for your student permit ID",
  permit_pending: "Purchase authorization is still pending",
  authorizing: "Waiting for the finalized Midnight permit and wallet consent",
  signing: "Approve the transaction in your wallet",
  submitting: "Sending the signed transaction to Cardano Preprod",
  submitted: "Transaction submitted",
  awaiting_confirmation: "Awaiting Cardano confirmation",
  uncertain: "Confirmation unavailable",
  confirmed: "Purchase confirmed",
  failed: "Purchase failed",
} as const;
type Phase = keyof typeof phaseLabels;

export function CheckoutModal({ item, onClose }: { item: CheckoutItem | null; onClose: () => void }) {
  const { wallet, session } = useStore();
  return item ? <LiveCheckout key={JSON.stringify([item.eventId, item.tierId, item.listingId, wallet?.pkh, session?.id])}
    item={item} onClose={onClose} /> : null;
}

function LiveCheckout({ item, onClose }: { item: CheckoutItem; onClose: () => void }) {
  const { apiOnline, cardanoConfig, wallet, session, refreshWallet, syncChainState, openWalletModal, refreshStudentCredential } = useStore();
  const [phase, setPhase] = useState<Phase>("ready");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingPurchase | null>(null);
  const [explorerUrl, setExplorerUrl] = useState<string | null>(null);
  const [studentClaim, setStudentClaim] = useState<ReturnType<typeof requireStudentPurchaseSource> | null>(null);
  const [publicPermit, setPublicPermit] = useState("");
  const running = useRef(false);

  const { eventId, tierId, listingId } = item;
  const resaleAssetId = item.listing?.assetId;
  const pkh = wallet?.pkh;
  const policy = cardanoConfig?.policyId;
  const genesis = cardanoConfig?.destinationGenesisHash;
  useEffect(() => {
    if (!pkh || !policy || !genesis || (listingId && !resaleAssetId)) return;
    const timer = window.setTimeout(() => {
      try {
        const saved = readPendingPurchase(window.localStorage, {
          eventId, tierId, resaleAssetId, buyerPkh: pkh, policyId: policy, destinationGenesisHash: genesis,
        });
        if (saved) {
          setPending(saved);
          setPhase(saved.acknowledged ? "awaiting_confirmation" : "uncertain");
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Saved purchase recovery is unavailable.");
      }
    });
    return () => window.clearTimeout(timer);
  }, [pkh, policy, genesis, eventId, tierId, listingId, resaleAssetId]);

  async function checkSettlement(saved: PendingPurchase) {
    setPending(saved);
    setPhase(saved.acknowledged ? "submitted" : "uncertain");
    const result = await pollTrackedPurchase(saved, getCardanoTxStatusApi, {
      onObservation: (status) => {
        if (status.state === "awaiting_confirmation" && saved.acknowledged) setPhase("awaiting_confirmation");
        else if (status.state === "uncertain") setPhase("uncertain");
      },
    });
    if (result.state === "confirmed" || result.state === "failed") {
      clearPendingPurchase(window.localStorage, saved);
      setPending(null);
      setPhase(result.state);
      setExplorerUrl(result.explorerUrl);
      if (result.state === "confirmed") {
        void syncChainState(eventId);
      } else {
        setError("Cardano recorded a failed script transaction. Check your wallet and collateral before retrying.");
      }
    } else {
      setPhase(result.state === "awaiting_confirmation" && saved.acknowledged ? "awaiting_confirmation" : "uncertain");
    }
  }

  async function start(submittedPermit?: string) {
    if (running.current || phase === "confirmed") return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      if (pending) {
        await checkSettlement(pending);
        return;
      }
      setPhase("checking");
      setExplorerUrl(null);
      if (!session || session.role !== "attendee") throw new Error("Sign in to a live attendee account to purchase tickets.");
      const actualWallet = await refreshWallet();
      requireLivePurchase({ quantity: item.qty, apiOnline, configured: !!cardanoConfig?.enabled, wallet: actualWallet });
      if (!actualWallet || !cardanoConfig?.relayerPkh || !policy || !genesis) throw new Error("Cardano Preprod purchase is unavailable.");
      if (actualWallet.pkh !== pkh) throw new Error("Your wallet account changed. Reopen checkout for the current account.");
      if (BigInt(actualWallet.lovelace) === 0n) throw new Error("Fund your wallet with Preprod tADA for the ticket and fees.");
      if (listingId && !resaleAssetId) throw new Error("Select a live Cardano resale listing.");

      const scope: PurchaseScope = {
        eventId, tierId, buyerPkh: actualWallet.pkh, policyId: policy, destinationGenesisHash: genesis, resaleAssetId,
      };
      const existing = readPendingPurchase(window.localStorage, scope);
      if (existing) {
        await checkSettlement(existing);
        return;
      }

      let receipt: PendingPurchase;
      const common = {
        walletId: actualWallet.id, relayerPkh: cardanoConfig.relayerPkh, destinationGenesisHash: genesis,
        buyerPkh: actualWallet.pkh, onSignatureRequested: () => setPhase("signing"),
        requirePreprodCollateral: async (txHash: string) => {
          const observed = await observeTrackedPurchase({ txHash }, getCardanoTxStatusApi);
          if (observed.state !== "confirmed") {
            throw new Error("Choose Cardano Preprod in your wallet and wait for its collateral transaction to confirm.");
          }
        },
      } as const;
      const track = (build: Parameters<typeof submitTrackedPurchase>[2]) => withPurchaseLock(scope, () =>
        submitTrackedPurchase(window.localStorage, scope, (save) => {
          return build((transaction) => {
            save(transaction);
            setPhase("submitting");
          });
        }));

      if (listingId) {
        const listing = (await getCardanoResalesApi(eventId)).find((candidate) => candidate.assetId === resaleAssetId &&
          candidate.ticket.extra.eventId === eventId && candidate.ticket.extra.tierId === tierId);
        if (!listing || listing.refUtxoTxHash !== item.listing?.refUtxoTxHash ||
            listing.refUtxoIndex !== item.listing?.refUtxoIndex || listing.askPriceLovelace !== item.listing?.askPriceLovelace) {
          throw new Error("The resale listing changed or is unavailable. Refresh the event and select it again.");
        }
        if (listing.ticket.extra.studentOnly && !confirmedStudentCredential(await refreshStudentCredential())) {
          throw new Error("Wait for your Midnight student credential to confirm before buying this resale ticket.");
        }
        receipt = await track((beforeSubmit) => buyPreprodResaleTx({
          ...common, beforeSubmit, assetId: listing.assetId, refUtxoTxHash: listing.refUtxoTxHash,
          refUtxoIndex: listing.refUtxoIndex, refUtxoLovelace: listing.refUtxoLovelace,
          askPriceLovelace: listing.askPriceLovelace, sellerPkh: listing.sellerPkh, ticket: listing.ticket,
          cosignStudentResale: async (input) => {
            const result = await cosignStudentResaleApi({ ...input, submit: true });
            if (!result.txHash) throw new Error("The Cardano relayer did not acknowledge submission.");
            return { txHash: result.txHash };
          },
          submitViaBackend: submitCardanoTxApi,
        }));
      } else {
        const registry = await getCardanoRegistryApi(eventId);
        if (registry?.state !== "confirmed" || !registry.onChain) {
          throw new Error("The event registry is not confirmed on Cardano Preprod. Check back after the organiser completes registration.");
        }
        const onChain = registry.onChain;
        const tier = onChain.datum.tiers.find((candidate) => candidate.tierId === tierId);
        if (onChain.datum.eventId !== eventId || !onChain.beaconUnit.startsWith(policy) || !tier ||
            tier.studentOnly !== item.studentOnly ||
            tier.priceLovelace !== item.unitLovelace) {
          throw new Error("The event tier changed or does not match the Cardano registry. Refresh the event.");
        }
        let permit: { permitId: string; expiresAtUnixMs: string; signature: string } | undefined;
        if (tier.studentOnly) {
          const [readiness, registration, credential] = await Promise.all([
            getPurchaseReadinessApi(eventId, tierId), getEventChainRegistrationApi(eventId), refreshStudentCredential(),
          ]);
          const claim = requireStudentPurchaseSource({ eventId, tierId, readiness, registration, credential, registry: onChain.datum });
          setStudentClaim(claim);
          if (!submittedPermit) {
            setPhase("permit");
            return;
          }
          const permitId = publicStudentValue(submittedPermit, "permit ID");
          setPhase("authorizing");
          const result = await obtainPurchaseAuthorization({
            eventId, tierId, permitId, quantity: 1, buyerPaymentKeyHash: actualWallet.pkh,
            sourceGenesisHash: claim.source.sourceGenesisHash, sourceContractAddress: claim.source.sourceContractAddress,
            destinationGenesisHash: genesis, destinationPolicyId: policy, verificationKey: onChain.datum.relayVerificationKey,
          }, actualWallet.addressHex, (address, payload) => signCip30Data(actualWallet.id, address, payload));
          permit = { permitId: result.authorization.permitId, expiresAtUnixMs: result.authorization.expiresAtUnixMs, signature: result.signature };
        }
        receipt = await track((beforeSubmit) => mintPreprodTicketTx({
          ...common, beforeSubmit, tierId, registryUtxo: onChain, permit,
          ticketName: `${item.eventTitle} · ${item.tierName}`, submitViaBackend: submitCardanoTxApi,
        }));
      }
      await checkSettlement(receipt);
    } catch (err) {
      setPhase(pending ? "uncertain" : err instanceof ApiClientError && err.status === 202 ? "permit_pending" : "failed");
      setError(err instanceof Error ? err.message : "Cardano purchase could not be completed.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const showPermit = studentClaim && wallet && !pending && phase !== "confirmed";
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={phase === "confirmed" ? "Purchase confirmed" : "Checking out"}>
      <div className="flex flex-col gap-5">
        <div className="flex items-start justify-between gap-4 border-b border-subtle pb-4">
          <div>
            <p className="type-section">{item.eventTitle}</p>
            <p className="type-micro mt-1 text-ink-secondary">{item.tierName} × {item.qty} {listingId ? "· Resale" : ""}</p>
          </div>
          <Price lkr={item.unitLkr * item.qty} stacked className="items-end" />
        </div>
        <dl className="flex items-baseline justify-between gap-2 text-[13px]">
          <dt className="type-body text-ink-secondary">Estimated Cardano network fee</dt>
          <dd className="type-data text-ink-primary">{formatAda(NETWORK_FEE_ADA)}</dd>
        </dl>
        <p role="status" className="type-body flex items-center gap-2">
          {busy && <LoaderCircle size={16} className="animate-spin" />}
          {phase === "confirmed" && <Check size={17} className="text-status-green" />}
          {phaseLabels[phase]}
        </p>
        {pending && (
          <p className="type-data break-all text-[12px] text-ink-secondary">
            Transaction ID {pending.txHash}. You can check this purchase again from Passes.
          </p>
        )}
        {error && (
          <p role="alert" className="type-body flex items-start gap-2 rounded-control border border-status-red bg-canvas p-3 text-status-red">
            <TriangleAlert size={16} className="mt-0.5 shrink-0" />{error}
          </p>
        )}
        {showPermit && (
          <form className="flex flex-col gap-2 rounded-control border border-subtle bg-canvas p-3" onSubmit={(event) => {
            event.preventDefault();
            void start(publicPermit);
          }}>
            <p className="type-section">Claim a permit with the student CLI</p>
            <p className="type-body text-[13px] text-ink-secondary">Run claim-managed using your private student file and the public values below. Paste the returned permit ID.</p>
            <dl className="break-all text-[12px]">
              <dt>Event ID</dt><dd className="font-mono">{eventId}</dd>
              <dt>Tier ID</dt><dd className="font-mono">{tierId}</dd>
              <dt>Buyer payment key hash</dt><dd className="font-mono">{wallet.pkh}</dd>
              <dt>Midnight deployment</dt><dd className="font-mono">{studentClaim.deployment}</dd>
            </dl>
            <label className="type-body flex flex-col gap-1">Public permit ID
              <input className="h-10 rounded-control border border-subtle bg-surface px-3 font-mono" required
                disabled={busy} spellCheck={false} autoComplete="off" value={publicPermit} onChange={(event) => setPublicPermit(event.target.value)} />
            </label>
            <Button type="submit" disabled={busy || !publicPermit.trim()}>Check permit and sign</Button>
          </form>
        )}
        {explorerUrl && (
          <a href={explorerUrl} target="_blank" rel="noreferrer" className="type-button inline-flex items-center gap-2 text-accent-blue hover:underline">
            View transaction on Preprod <ExternalLink size={14} />
          </a>
        )}
        {phase === "confirmed" ? (
          <Button block onClick={onClose}>Done</Button>
        ) : (
          <div className="flex gap-2">
            {(!wallet?.isLive || wallet.wrongNetwork || !wallet.hasCollateral) && (
              <Button variant="outline" disabled={busy} onClick={() => openWalletModal()}>Open wallet</Button>
            )}
            {!showPermit && (
              <Button className="flex-1" disabled={busy} onClick={() => void start()}>
                {pending ? "Check confirmation" : "Continue purchase"}
              </Button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
