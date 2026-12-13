"use client";

import { Check, ExternalLink, KeyRound, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ApiClientError,
  getCardanoRegistryApi,
  getCardanoResalesApi,
  getCardanoTxStatusApi,
  getEventChainRegistrationApi,
  getPurchaseReadinessApi,
  requestPurchaseChallengeApi,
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
import { requireStudentPurchaseSource } from "@/lib/cardano/student-purchase";
import { buyPreprodResaleTx, mintPreprodTicketTx } from "@/lib/cardano/tx-builders";
import { signCip30Data } from "@/lib/cardano/wallet";
import { NETWORK_FEE_ADA, type Listing } from "@/lib/data";
import { formatAda } from "@/lib/format";
import { useStore } from "@/lib/store";
import {
  resolveStudentPurchasePermit,
  saveCompanionPairing,
  StudentCompanionPairingRequiredError,
} from "@/lib/student-companion-client";
import { readStudentIdentity } from "@/lib/student-identity";
import { Button, cx, Modal, Price } from "./ui";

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
  ready: "Ready to check your ticket purchase",
  checking: "Checking wallet and ticket availability",
  proving: "Generating private eligibility proof",
  confirming_permit: "Confirming Midnight permit",
  permit_pending: "Purchase authorization is still pending",
  authorizing: "Awaiting wallet approval",
  signing: "Awaiting wallet approval",
  submitting: "Confirming ticket purchase",
  submitted: "Confirming ticket purchase",
  awaiting_confirmation: "Confirming ticket purchase",
  uncertain: "Confirmation unavailable",
  confirmed: "Purchase confirmed",
  failed: "Purchase failed",
} as const;
type Phase = keyof typeof phaseLabels;

async function withStudentEventClaimLock<T>(accountId: string, eventId: string, run: () => Promise<T>): Promise<T> {
  if (!navigator.locks) {
    throw new Error("Use a wallet browser that supports secure checkout locking.");
  }
  return await navigator.locks.request(
    `portkey:student-claim-lock:v1:${accountId}:${eventId}`,
    { ifAvailable: true },
    (lock) => {
      if (!lock) {
        throw new Error("A student ticket claim for this event is already in progress in another tab.");
      }
      return run();
    },
  );
}

export function CheckoutModal({ item, onClose }: { item: CheckoutItem | null; onClose: () => void }) {
  const { wallet, session } = useStore();
  return item ? (
    <LiveCheckout
      key={JSON.stringify([item.eventId, item.tierId, item.listingId, wallet?.pkh, session?.id])}
      item={item}
      onClose={onClose}
    />
  ) : null;
}

function LiveCheckout({ item, onClose }: { item: CheckoutItem; onClose: () => void }) {
  const {
    apiOnline,
    backendAccountId,
    cardanoConfig,
    wallet,
    session,
    verified,
    refreshWallet,
    syncChainState,
    openWalletModal,
    openVerify,
    refreshStudentCredential,
  } = useStore();

  const [phase, setPhase] = useState<Phase>("ready");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingPurchase | null>(null);
  const [explorerUrl, setExplorerUrl] = useState<string | null>(null);
  const [companionPrompt, setCompanionPrompt] = useState<StudentCompanionPairingRequiredError | null>(null);
  const [pairingTokenInput, setPairingTokenInput] = useState("");
  const [needsKeyRestore, setNeedsKeyRestore] = useState(false);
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
          eventId,
          tierId,
          resaleAssetId,
          buyerPkh: pkh,
          policyId: policy,
          destinationGenesisHash: genesis,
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

  async function start() {
    if (running.current || phase === "confirmed") return;
    running.current = true;
    setBusy(true);
    setError(null);
    setCompanionPrompt(null);
    setNeedsKeyRestore(false);
    try {
      if (pending) {
        await checkSettlement(pending);
        return;
      }
      setPhase("checking");
      setExplorerUrl(null);
      if (!session || session.role !== "attendee") {
        throw new Error("Sign in to a live attendee account to purchase tickets.");
      }
      const actualWallet = await refreshWallet();
      requireLivePurchase({
        quantity: item.qty,
        apiOnline,
        configured: !!cardanoConfig?.enabled,
        wallet: actualWallet,
      });
      if (!actualWallet || !cardanoConfig?.relayerPkh || !policy || !genesis) {
        throw new Error("Cardano Preprod purchase is unavailable.");
      }
      if (actualWallet.pkh !== pkh) {
        throw new Error("Your wallet account changed. Reopen checkout for the current account.");
      }
      if (BigInt(actualWallet.lovelace) === 0n) {
        throw new Error("Fund your wallet with Preprod tADA for the ticket and fees.");
      }
      if (listingId && !resaleAssetId) {
        throw new Error("Select a live Cardano resale listing.");
      }

      const scope: PurchaseScope = {
        eventId,
        tierId,
        buyerPkh: actualWallet.pkh,
        policyId: policy,
        destinationGenesisHash: genesis,
        resaleAssetId,
      };
      const existing = readPendingPurchase(window.localStorage, scope);
      if (existing) {
        await checkSettlement(existing);
        return;
      }

      const common = {
        walletId: actualWallet.id,
        relayerPkh: cardanoConfig.relayerPkh,
        destinationGenesisHash: genesis,
        buyerPkh: actualWallet.pkh,
        onSignatureRequested: () => setPhase("signing"),
        requirePreprodCollateral: async (txHash: string) => {
          const observed = await observeTrackedPurchase({ txHash }, getCardanoTxStatusApi);
          if (observed.state !== "confirmed") {
            throw new Error("Choose Cardano Preprod in your wallet and wait for its collateral transaction to confirm.");
          }
        },
      } as const;
      const track = (build: Parameters<typeof submitTrackedPurchase>[2]) =>
        withPurchaseLock(scope, () =>
          submitTrackedPurchase(window.localStorage, scope, (save) => {
            return build((transaction) => {
              save(transaction);
              setPhase("submitting");
            });
          }),
        );

      let receipt: PendingPurchase;
      if (listingId) {
        const listing = (await getCardanoResalesApi(eventId)).find(
          (candidate) =>
            candidate.assetId === resaleAssetId &&
            candidate.ticket.extra.eventId === eventId &&
            candidate.ticket.extra.tierId === tierId,
        );
        if (
          !listing ||
          listing.refUtxoTxHash !== item.listing?.refUtxoTxHash ||
          listing.refUtxoIndex !== item.listing?.refUtxoIndex ||
          listing.askPriceLovelace !== item.listing?.askPriceLovelace
        ) {
          throw new Error("The resale listing changed or is unavailable. Refresh the event and select it again.");
        }
        if (listing.ticket.extra.studentOnly) {
          throw new Error("Student ticket resale is temporarily unavailable.");
        }
        receipt = await track((beforeSubmit) =>
          buyPreprodResaleTx({
            ...common,
            beforeSubmit,
            assetId: listing.assetId,
            refUtxoTxHash: listing.refUtxoTxHash,
            refUtxoIndex: listing.refUtxoIndex,
            refUtxoLovelace: listing.refUtxoLovelace,
            askPriceLovelace: listing.askPriceLovelace,
            sellerPkh: listing.sellerPkh,
            ticket: listing.ticket,
            submitViaBackend: submitCardanoTxApi,
          }),
        );
      } else {
        const registry = await getCardanoRegistryApi(eventId);
        if (registry?.state !== "confirmed" || !registry.onChain) {
          throw new Error(
            "The event registry is not confirmed on Cardano Preprod. Check back after the organiser completes registration.",
          );
        }
        const onChain = registry.onChain;
        const tier = onChain.datum.tiers.find((candidate) => candidate.tierId === tierId);
        if (
          onChain.datum.eventId !== eventId ||
          !onChain.beaconUnit.startsWith(policy) ||
          !tier ||
          tier.studentOnly !== item.studentOnly ||
          tier.priceLovelace !== item.unitLovelace
        ) {
          throw new Error("The event tier changed or does not match the Cardano registry. Refresh the event.");
        }
        if (tier.sold >= tier.supply) {
          throw new Error("This ticket tier is sold out.");
        }

        if (tier.studentOnly) {
          if (!backendAccountId) {
            throw new Error("Sign in to a live attendee account to buy student tickets.");
          }
          const [readiness, registration, credential] = await Promise.all([
            getPurchaseReadinessApi(eventId, tierId),
            getEventChainRegistrationApi(eventId),
            refreshStudentCredential(),
          ]);
          const claim = requireStudentPurchaseSource({
            eventId,
            tierId,
            readiness,
            registration,
            credential,
            registry: onChain.datum,
          });
          const localIdentity = readStudentIdentity(window.localStorage, backendAccountId);
          if (!localIdentity) {
            setNeedsKeyRestore(true);
            throw new Error(
              "Your private student key is not on this browser. Restore your credential backup in Verify university status.",
            );
          }

          receipt = await withStudentEventClaimLock(backendAccountId, eventId, async () => {
            const { permitId } = await resolveStudentPurchasePermit({
              accountId: backendAccountId,
              identity: localIdentity,
              source: claim.source,
              registry: onChain.datum,
              eventId,
              tierId,
              buyerPaymentKeyHash: actualWallet.pkh,
              storage: window.localStorage,
              probeRelayPermitFinalized: async (candidatePermitId) => {
                const probe = await requestPurchaseChallengeApi(
                  eventId,
                  tierId,
                  candidatePermitId,
                  actualWallet.addressHex,
                );
                return probe.state === "ready";
              },
              onPhase: (next) => {
                setPhase(next === "generating_proof" ? "proving" : "confirming_permit");
              },
            });

            setPhase("confirming_permit");
            const result = await obtainPurchaseAuthorization(
              {
                eventId,
                tierId,
                permitId,
                quantity: 1,
                buyerPaymentKeyHash: actualWallet.pkh,
                sourceGenesisHash: claim.source.sourceGenesisHash,
                sourceContractAddress: claim.source.sourceContractAddress,
                destinationGenesisHash: genesis,
                destinationPolicyId: policy,
                verificationKey: onChain.datum.relayVerificationKey,
              },
              actualWallet.addressHex,
              async (address, payload) => {
                setPhase("authorizing");
                try {
                  return await signCip30Data(actualWallet.id, address, payload);
                } finally {
                  setPhase("confirming_permit");
                }
              },
            );
            const permit = {
              permitId: result.authorization.permitId,
              expiresAtUnixMs: result.authorization.expiresAtUnixMs,
              signature: result.signature,
            };

            return track((beforeSubmit) =>
              mintPreprodTicketTx({
                ...common,
                beforeSubmit,
                tierId,
                registryUtxo: onChain,
                permit,
                ticketName: `${item.eventTitle} · ${item.tierName}`,
                submitViaBackend: submitCardanoTxApi,
              }),
            );
          });
        } else {
          receipt = await track((beforeSubmit) =>
            mintPreprodTicketTx({
              ...common,
              beforeSubmit,
              tierId,
              registryUtxo: onChain,
              ticketName: `${item.eventTitle} · ${item.tierName}`,
              submitViaBackend: submitCardanoTxApi,
            }),
          );
        }
      }
      await checkSettlement(receipt);
    } catch (err) {
      if (err instanceof StudentCompanionPairingRequiredError) {
        setCompanionPrompt(err);
        setPhase("ready");
        setError(null);
      } else {
        setPhase(pending ? "uncertain" : err instanceof ApiClientError && err.status === 202 ? "permit_pending" : "failed");
        setError(err instanceof Error ? err.message : "Cardano purchase could not be completed.");
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const handleCompanionPair = (event: FormEvent) => {
    event.preventDefault();
    if (!companionPrompt || busy) return;
    try {
      saveCompanionPairing(window.localStorage, {
        url: companionPrompt.companionUrl,
        token: pairingTokenInput,
      });
      setPairingTokenInput("");
      setCompanionPrompt(null);
      void start();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save local student companion pairing.");
    }
  };

  const studentStepIndex =
    phase === "proving"
      ? 1
      : phase === "confirming_permit" || phase === "permit_pending"
        ? 2
        : phase === "authorizing" || phase === "signing"
          ? 3
          : phase === "submitting" || phase === "submitted" || phase === "awaiting_confirmation" || phase === "confirmed"
            ? 4
            : 0;

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={phase === "confirmed" ? "Purchase confirmed" : "Checking out"}>
      <div className="flex flex-col gap-5">
        <div className="flex items-start justify-between gap-4 border-b border-subtle pb-4">
          <div>
            <p className="type-section">{item.eventTitle}</p>
            <p className="type-micro mt-1 text-ink-secondary">
              {item.tierName} × {item.qty} {listingId ? "· Resale" : ""}
            </p>
          </div>
          <Price lkr={item.unitLkr * item.qty} stacked className="items-end" />
        </div>

        <dl className="flex items-baseline justify-between gap-2 text-[13px]">
          <dt className="type-body text-ink-secondary">Estimated Cardano network fee</dt>
          <dd className="type-data shrink-0 text-ink-primary">{formatAda(NETWORK_FEE_ADA)}</dd>
        </dl>

        {item.studentOnly && !listingId && (
          <ol className="grid grid-cols-4 gap-1.5 rounded-control border border-subtle bg-canvas p-3 text-[11px]">
            {[
              { n: 1, label: "Eligibility proof" },
              { n: 2, label: "Midnight permit" },
              { n: 3, label: "Wallet approval" },
              { n: 4, label: "Ticket confirm" },
            ].map((step) => (
              <li
                key={step.n}
                className={cx(
                  "border-t-2 pt-1.5",
                  phase === "confirmed" || studentStepIndex > step.n
                    ? "border-status-green text-ink-primary"
                    : studentStepIndex === step.n
                      ? "border-accent-blue font-medium text-ink-primary"
                      : "border-subtle text-ink-secondary",
                )}
              >
                {step.n}. {step.label}
              </li>
            ))}
          </ol>
        )}

        <p role="status" className="type-body flex items-center gap-2">
          {busy && <LoaderCircle size={16} className="animate-spin text-accent-blue" />}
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
            <TriangleAlert size={16} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </p>
        )}

        {companionPrompt && (
          <form onSubmit={handleCompanionPair} className="flex flex-col gap-3 rounded-control border border-subtle bg-canvas p-3.5">
            <div className="flex items-start gap-2.5">
              <KeyRound size={16} className="mt-0.5 shrink-0 text-accent-blue" />
              <div>
                <p className="type-section text-[14px]">Connect local student prover</p>
                <p className="type-body mt-1 text-[13px] text-ink-secondary">
                  {companionPrompt.message}
                </p>
                <p className="mt-1.5 font-mono text-[11px] text-ink-secondary">
                  npm --prefix apps/backend run student:companion
                </p>
              </div>
            </div>
            {companionPrompt.reason !== "offline" && (
              <label className="type-body flex flex-col gap-1.5 text-[13px]">
                <span>Pairing token</span>
                <input
                  type="password"
                  required
                  minLength={32}
                  disabled={busy}
                  spellCheck={false}
                  autoComplete="off"
                  value={pairingTokenInput}
                  onChange={(event) => setPairingTokenInput(event.target.value)}
                  className="h-10 min-w-0 rounded-control border border-field bg-surface px-3 font-mono text-ink-primary focus:border-strong"
                />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              {companionPrompt.reason === "offline" ? (
                <Button type="button" disabled={busy} onClick={() => void start()}>
                  Retry companion connection
                </Button>
              ) : (
                <Button type="submit" disabled={busy || pairingTokenInput.trim().length < 32}>
                  Pair and generate proof
                </Button>
              )}
            </div>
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
          <div className="flex flex-col gap-2 min-[375px]:flex-row">
            {(!wallet?.isLive || wallet.wrongNetwork || !wallet.hasCollateral) && (
              <Button variant="outline" disabled={busy} onClick={() => openWalletModal()}>Open wallet</Button>
            )}
            {(needsKeyRestore || (item.studentOnly && !listingId && !verified)) && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  onClose();
                  openVerify();
                }}
              >
                {needsKeyRestore ? "Restore student key" : "Verify university status"}
              </Button>
            )}
            {!companionPrompt && (
              <Button className="min-[375px]:flex-1" disabled={busy} onClick={() => void start()}>
                {pending ? "Check confirmation" : "Continue purchase"}
              </Button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
