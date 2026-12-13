"use client";

import { Check, ExternalLink, ShieldCheck, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ApiClientError,
  fetchMe,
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
import { confirmedRegistry } from "@/lib/cardano/event-sales";
import { requireOrganizerPayout, signCip30Data } from "@/lib/cardano/wallet";
import { NETWORK_FEE_ADA, type Listing } from "@/lib/data";
import { formatAda } from "@/lib/format";
import { useStore } from "@/lib/store";
import {
  resolveStudentPurchasePermit,
  StudentCompanionActionError,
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
  device_approval: "Waiting for your approval on this computer",
  device_paused: "Student verification paused",
  proving: "Checking your student pass privately",
  confirming_permit: "Confirming student eligibility on Midnight",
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
  const { wallet, session, backendAccountId } = useStore();
  return item ? (
    <LiveCheckout
      key={JSON.stringify([item.eventId, item.tierId, item.listingId, wallet?.pkh, session?.id, backendAccountId])}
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
  const [approvalMatch, setApprovalMatch] = useState("");
  const approval = useRef<AbortController | null>(null);
  useEffect(() => () => approval.current?.abort(), []);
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
    const controller = new AbortController();
    approval.current = controller;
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

      // Resolve payout before requesting a single-use student permit.
      const registry = confirmedRegistry(await getCardanoRegistryApi(eventId), eventId, policy);
      if (!registry) {
        throw new Error("The event registry could not be verified on Cardano Preprod. Check back after registration.");
      }
      const onChain = registry.onChain;
      const common = {
        organizerAddressHex: requireOrganizerPayout(registry.local.organizerAddressHex, onChain.datum.organizerPkh),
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
        const tier = onChain.datum.tiers.find((candidate) => candidate.tierId === tierId);
        if (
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
          // Verify the funding network before consuming a one-per-event student permit.
          // The builder checks the freshly selected input again before asking for a signature.
          if (!actualWallet.collateralTxHash) throw new Error("Reconnect your Preprod wallet to check collateral.");
          await common.requirePreprodCollateral(actualWallet.collateralTxHash);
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
              "This browser doesn’t have your student pass. Use the browser where you verified or restore your backup.",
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
              approval: {
                sessionStorage: window.sessionStorage,
                signal: controller.signal,
                onPrompt: (match) => {
                  setApprovalMatch(match);
                  setPhase("device_approval");
                },
                onApproved: async () => {
                  setPhase("checking");
                  // The student may have switched accounts while the desktop prompt was open.
                  const [current, me] = await Promise.all([refreshWallet(), fetchMe()]);
                  if (me?.account.id !== backendAccountId) {
                    throw new Error("Your sign-in changed. Sign in again before using your student pass.");
                  }
                  requireLivePurchase({ quantity: item.qty, apiOnline, configured: !!cardanoConfig.enabled, wallet: current });
                  if (current?.pkh !== actualWallet.pkh || current.collateralTxHash !== actualWallet.collateralTxHash ||
                      readStudentIdentity(window.localStorage, backendAccountId)?.commitmentHex !== localIdentity.commitmentHex) {
                    throw new Error("Your wallet or student pass changed. Reopen checkout to check it again.");
                  }
                },
              },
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

            controller.signal.throwIfAborted();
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
      if (controller.signal.aborted) {
        setPhase("ready");
      } else if (err instanceof StudentCompanionPairingRequiredError) {
        setCompanionPrompt(err);
        setPhase("device_paused");
      } else if (err instanceof StudentCompanionActionError) {
        const pendingPermit = err.code === "PERMIT_SUBMISSION_UNCERTAIN";
        setPhase(pendingPermit ? "permit_pending" : "failed");
        setNeedsKeyRestore(err.code === "CREDENTIAL_NOT_REGISTERED");
        const messages: Partial<Record<typeof err.code, string>> = {
          CREDENTIAL_NOT_REGISTERED: "We couldn’t verify this pass. Use the browser where you verified or restore the original backup.",
          EVENT_ALREADY_CLAIMED: "You’ve already claimed a student ticket for this event. Check Passes or retry with the original wallet and tier.",
          TIER_NOT_ELIGIBLE: "This tier isn’t available for student tickets. Refresh the event and try again.",
          DEPLOYMENT_MISMATCH: "Your student pass and this event use different networks. Contact the event team.",
          PERMIT_SUBMISSION_UNCERTAIN: "We’re waiting for your previous request. Check again shortly with the same wallet and ticket.",
          PROOF_SERVER_UNAVAILABLE: "Student verification is unavailable on this computer. Ask the event team to check Portkey Student.",
        };
        setError(messages[err.code] ?? "We couldn’t check your student pass. Wait a moment and try again with the same wallet.");
      } else {
        setPhase(pending ? "uncertain" : err instanceof ApiClientError && err.status === 202 ? "permit_pending" : "failed");
        setError(err instanceof Error ? err.message : "Cardano purchase could not be completed.");
      }
    } finally {
      approval.current = null;
      running.current = false;
      setBusy(false);
    }
  }

  const awaitingDevice = phase === "device_approval";
  const close = () => {
    if (awaitingDevice) approval.current?.abort();
    if (!busy || awaitingDevice) onClose();
  };

  const studentStepIndex =
    phase === "proving" || awaitingDevice || phase === "device_paused"
      ? 1
      : phase === "confirming_permit" || phase === "permit_pending"
        ? 2
        : phase === "authorizing" || phase === "signing"
          ? 3
          : phase === "submitting" || phase === "submitted" || phase === "awaiting_confirmation" || phase === "confirmed"
            ? 4
            : 0;

  return (
    <Modal open onClose={close} title={phase === "confirmed" ? "Purchase confirmed" : "Checking out"}>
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
              { n: 1, label: "Student pass" },
              { n: 2, label: "Eligibility" },
              { n: 3, label: "Wallet approval" },
              { n: 4, label: "Ticket" },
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

        {item.studentOnly && !listingId && phase === "ready" && (
          <p className="type-body text-[13px] text-ink-secondary">
            Continuing links your student discount to this wallet and ticket type for this event.
            If Portkey Student opens, approve the check on this computer. You’ll review payment separately in your wallet.
          </p>
        )}

        {awaitingDevice && (
          <div className="flex items-start gap-2.5 rounded-control border border-subtle bg-canvas p-3.5" role="status">
            <ShieldCheck size={17} className="mt-0.5 shrink-0 text-accent-blue" />
            <div>
              <p className="type-section text-[14px]">Check the Portkey Student window</p>
              <p className="type-body mt-1 text-[13px] text-ink-secondary">
                Select <strong>Allow</strong> only if the website matches and both windows show{" "}
                <strong className="font-mono text-ink-primary">{approvalMatch}</strong>.
                This lets Portkey check your pass for up to an hour. No typing is needed.
              </p>
            </div>
          </div>
        )}

        {companionPrompt && (
          <p role="alert" className="type-body rounded-control border border-subtle bg-canvas p-3.5 text-[13px] text-ink-secondary">
            {companionPrompt.message}
          </p>
        )}

        {explorerUrl && (
          <a href={explorerUrl} target="_blank" rel="noreferrer" className="type-button inline-flex items-center gap-2 text-accent-blue hover:underline">
            View transaction on Preprod <ExternalLink size={14} />
          </a>
        )}

        {awaitingDevice ? (
          <Button variant="outline" block onClick={() => approval.current?.abort()}>Cancel approval</Button>
        ) : phase === "confirmed" ? (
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
                {needsKeyRestore ? "Restore student pass" : "Verify university status"}
              </Button>
            )}
            {!needsKeyRestore && (
              <Button className="min-[375px]:flex-1" disabled={busy} onClick={() => void start()}>
                {pending ? "Check confirmation" : companionPrompt ? "Try again" : "Continue purchase"}
              </Button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
