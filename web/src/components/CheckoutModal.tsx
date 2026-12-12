"use client";

import { Check, ExternalLink, LoaderCircle, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  cosignStudentResaleApi,
  getCardanoRegistryApi,
  getCardanoTxStatusApi,
  getEventChainRegistrationApi,
  getPurchaseReadinessApi,
  submitCardanoTxApi,
} from "@/lib/api";
import { buyPreprodResaleTx, mintPreprodTicketTx } from "@/lib/cardano/tx-builders";
import { obtainPurchaseAuthorization } from "@/lib/cardano/purchase-authorization";
import { publicStudentValue, requireStudentPurchaseSource } from "@/lib/cardano/student-purchase";
import { signCip30Data } from "@/lib/cardano/wallet";
import { LOVELACE_PER_ADA, NETWORK_FEE_ADA, type Listing } from "@/lib/data";
import { formatAda } from "@/lib/format";
import { useStore } from "@/lib/store";
import { Button, Modal, Price, cx } from "./ui";

export type CheckoutItem = {
  eventId: string;
  eventTitle: string;
  tierId: string;
  tierName: string;
  qty: number;
  studentOnly: boolean;
  unitLkr: number;
  listingId?: string;
  listing?: Listing;
  royaltyPct: number;
};

const STEPS = [
  "Checking pass",
  "Sign in wallet",
  "Confirming",
  "Confirmed",
];

export function CheckoutModal({ item, onClose }: { item: CheckoutItem | null; onClose: () => void }) {
  const { buy, apiOnline, cardanoConfig, wallet, syncChainState, openWalletModal, refreshStudentCredential } = useStore();
  const [step, setStep] = useState(0);
  const [done, setDone] = useState(false);
  const [txHash, setTxHash] = useState<string>("");
  const [explorerUrl, setExplorerUrl] = useState<string>("https://preprod.cexplorer.io/tx/");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [studentClaim, setStudentClaim] = useState<ReturnType<typeof requireStudentPurchaseSource> | null>(null);
  const [publicPermit, setPublicPermit] = useState("");
  const runningRef = useRef(false);

  const runLiveOrPreviewCheckout = useCallback(
    async (activeItem: CheckoutItem, submittedPermit?: string) => {
      if (runningRef.current) return;
      runningRef.current = true;
      setErrorMsg(null);
      setStep(0);
      setDone(false);
      setTxHash("");

      try {
        const canRunOnChain = Boolean(
          apiOnline &&
            cardanoConfig?.enabled &&
            cardanoConfig.relayerPkh &&
            wallet?.isLive &&
            !wallet.wrongNetwork &&
            wallet.hasCollateral,
        );
        if (activeItem.studentOnly && (!canRunOnChain || !wallet?.pkh)) {
          throw new Error("Connect your funded Cardano Preprod wallet and check that the live purchase service is available.");
        }

        if (canRunOnChain && cardanoConfig && cardanoConfig.relayerPkh && wallet) {
          // 1. Check resale listing on-chain OR primary registry on-chain
          if (activeItem.listing?.assetId && activeItem.listing.refUtxoTxHash && activeItem.listing.refUtxoIndex !== undefined && activeItem.listing.sellerPkh) {
            const listing = activeItem.listing;
            setStep(1);
            const result = await buyPreprodResaleTx({
              walletId: wallet.id,
              relayerPkh: cardanoConfig.relayerPkh,
              destinationGenesisHash: cardanoConfig.destinationGenesisHash,
              assetId: listing.assetId!,
              refUtxoTxHash: listing.refUtxoTxHash!,
              refUtxoIndex: listing.refUtxoIndex!,
              askPriceLovelace:
                Math.round((activeItem.unitLkr / (cardanoConfig.referenceRateLkrPerAda || 200)) * LOVELACE_PER_ADA),
              sellerPkh: listing.sellerPkh!,
              ticket: {
                name: listing.ticketName ?? activeItem.tierName,
                version: 1,
                extra: {
                  eventId: activeItem.eventId,
                  tierId: activeItem.tierId,
                  faceValueLovelace:
                    listing.faceValueLovelace ??
                    Math.round((activeItem.unitLkr / (cardanoConfig.referenceRateLkrPerAda || 200)) * LOVELACE_PER_ADA),
                  maxResaleBps: listing.maxResaleBps ?? 10_500,
                  royaltyBps: listing.royaltyBps ?? activeItem.royaltyPct * 100,
                  organizerPkh: listing.organizerPkh ?? cardanoConfig.relayerPkh,
                  authorizedHolderPkh: listing.sellerPkh!,
                  studentOnly: Boolean(listing.studentOnly),
                  status: "listed",
                  askPriceLovelace: Math.round(
                    (activeItem.unitLkr / (cardanoConfig.referenceRateLkrPerAda || 200)) * LOVELACE_PER_ADA,
                  ),
                },
              },
              buyerPkh: wallet.pkh,
              cosignStudentResale: async (input) => {
                const res = await cosignStudentResaleApi({ ...input, submit: true });
                if (!res.txHash) throw new Error("Relayer co-sign did not return txHash");
                return { txHash: res.txHash };
              },
              submitViaBackend: submitCardanoTxApi,
            });
            setTxHash(result.txHash);
            setExplorerUrl(`${cardanoConfig.explorerBaseUrl}/tx/${result.txHash}`);
            setStep(2);

            for (let i = 0; i < 30; i++) {
              const status = await getCardanoTxStatusApi(result.txHash).catch(() => null);
              if (status?.confirmed) break;
              await new Promise((r) => setTimeout(r, 2000));
            }
            buy({
              eventId: activeItem.eventId,
              tierId: activeItem.tierId,
              qty: activeItem.qty,
              listingId: activeItem.listingId,
              txHash: result.txHash,
              assetId: listing.assetId,
            });
            void syncChainState(activeItem.eventId);
            setStep(3);
            setDone(true);
            return;
          }

          const registry = await getCardanoRegistryApi(activeItem.eventId);
          if (registry?.registered && registry.onChain) {
            const onChain = registry.onChain;
            const tierCfg = onChain.datum.tiers.find((t) => t.tierId === activeItem.tierId);
            let permitProof: { permitId: string; expiresAtUnixMs: string; signature: string } | undefined;

            if (tierCfg?.studentOnly) {
              if (activeItem.qty !== 1 || !cardanoConfig.policyId || onChain.datum.eventId !== activeItem.eventId ||
                  !onChain.beaconUnit.startsWith(cardanoConfig.policyId)) {
                throw new Error("The wallet can authorize one ticket for the configured event and Cardano policy.");
              }
              const [readiness, registration, credential] = await Promise.all([
                getPurchaseReadinessApi(activeItem.eventId, activeItem.tierId),
                getEventChainRegistrationApi(activeItem.eventId),
                refreshStudentCredential(),
              ]);
              const claim = requireStudentPurchaseSource({
                eventId: activeItem.eventId, tierId: activeItem.tierId, readiness, registration, credential, registry: onChain.datum,
              });
              setStudentClaim(claim);
              if (!submittedPermit) return;
              const permitId = publicStudentValue(submittedPermit, "permit ID");
              const auth = await obtainPurchaseAuthorization({
                permitId,
                eventId: activeItem.eventId,
                tierId: activeItem.tierId,
                buyerPaymentKeyHash: wallet.pkh,
                quantity: 1,
                sourceGenesisHash: onChain.datum.sourceGenesisHash,
                sourceContractAddress: onChain.datum.sourceContractAddress,
                destinationGenesisHash: cardanoConfig.destinationGenesisHash,
                destinationPolicyId: cardanoConfig.policyId,
                verificationKey: onChain.datum.relayVerificationKey,
              }, wallet.addressHex, (address, payload) => {
                setStep(1);
                return signCip30Data(wallet.id, address, payload);
              });
              permitProof = {
                permitId: auth.authorization.permitId,
                expiresAtUnixMs: auth.authorization.expiresAtUnixMs,
                signature: auth.signature,
              };
            }

            setStep(1);
            const result = await mintPreprodTicketTx({
              walletId: wallet.id,
              relayerPkh: cardanoConfig.relayerPkh,
              destinationGenesisHash: cardanoConfig.destinationGenesisHash,
              registryUtxo: {
                txHash: onChain.txHash,
                outputIndex: onChain.outputIndex,
                beaconUnit: onChain.beaconUnit,
                datum: onChain.datum,
              },
              tierId: activeItem.tierId,
              ticketName: `${activeItem.eventTitle} · ${activeItem.tierName}`,
              buyerPkh: wallet.pkh,
              permit: permitProof,
              submitViaBackend: submitCardanoTxApi,
            });
            setTxHash(result.txHash);
            setExplorerUrl(`${cardanoConfig.explorerBaseUrl}/tx/${result.txHash}`);
            setStep(2);

            for (let i = 0; i < 30; i++) {
              const status = await getCardanoTxStatusApi(result.txHash).catch(() => null);
              if (status?.confirmed) break;
              await new Promise((r) => setTimeout(r, 2000));
            }
            buy({
              eventId: activeItem.eventId,
              tierId: activeItem.tierId,
              qty: activeItem.qty,
              txHash: result.txHash,
              assetId: result.assetId,
            });
            void syncChainState(activeItem.eventId);
            setStep(3);
            setDone(true);
            return;
          }
        }
        if (activeItem.studentOnly) throw new Error("The on-chain registry or student resale is unavailable for this purchase.");

        // Seamless demo preview fallback when offline / unregistered seed event / preview wallet
        await new Promise((r) => setTimeout(r, 700));
        setStep(1);
        await new Promise((r) => setTimeout(r, 900));
        setStep(2);
        await new Promise((r) => setTimeout(r, 900));
        const created = buy({
          eventId: activeItem.eventId,
          tierId: activeItem.tierId,
          qty: activeItem.qty,
          listingId: activeItem.listingId,
        });
        const hash = created[0]?.txHash ?? "";
        setTxHash(hash);
        setExplorerUrl(`https://preprod.cexplorer.io/tx/${hash}`);
        setStep(3);
        setDone(true);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Transaction could not be completed.");
      } finally {
        runningRef.current = false;
      }
    },
    [apiOnline, buy, cardanoConfig, syncChainState, wallet, refreshStudentCredential],
  );

  useEffect(() => {
    if (!item) return;
    const t = window.setTimeout(() => {
      setStudentClaim(null);
      setPublicPermit("");
      void runLiveOrPreviewCheckout(item);
    }, 0);
    return () => window.clearTimeout(t);
  }, [item, runLiveOrPreviewCheckout]);

  if (!item) return null;

  const subtotal = item.unitLkr * item.qty;
  const txShort = txHash ? `${txHash.slice(0, 10)}…${txHash.slice(-6)}` : "";

  return (
    <Modal open={!!item} onClose={onClose} title={done ? "Pass added to your Passes" : "Checking out"}>
      <div className="flex flex-col gap-5">
        {/* Item summary */}
        <div className="flex items-start justify-between gap-4 border-b border-subtle pb-4">
          <div>
            <p className="type-section">{item.eventTitle}</p>
            <p className="type-micro mt-1 text-ink-secondary">
              {item.tierName} × {item.qty} {item.listingId ? "· Resale" : ""}
            </p>
          </div>
          <Price lkr={subtotal} stacked className="items-end" />
        </div>

        {studentClaim && wallet && !item.listingId && !done && (
          <form className="flex flex-col gap-2 rounded-control border border-subtle bg-canvas p-3" onSubmit={(event) => {
            event.preventDefault();
            void runLiveOrPreviewCheckout(item, publicPermit);
          }}>
            <p className="type-section">Claim a permit with the student CLI</p>
            <p className="type-body text-[13px] text-ink-secondary">Run `claim-managed` with your private student file and the public values below. Paste the returned permit ID.</p>
            <dl className="break-all text-[12px]">
              <dt>Event ID</dt><dd className="font-mono">{item.eventId}</dd>
              <dt>Tier ID</dt><dd className="font-mono">{item.tierId}</dd>
              <dt>Buyer payment key hash</dt><dd className="font-mono">{wallet.pkh}</dd>
              <dt>Midnight deployment</dt><dd className="font-mono">{studentClaim.deployment}</dd>
            </dl>
            <label className="type-body flex flex-col gap-1">Public permit ID
              <input className="h-10 rounded-control border border-subtle bg-surface px-3 font-mono" required
                spellCheck={false} autoComplete="off" value={publicPermit} onChange={(event) => setPublicPermit(event.target.value)} />
            </label>
            <Button type="submit" disabled={!publicPermit.trim()}>Check permit and sign</Button>
          </form>
        )}

        {/* Collateral / Network prompt if live wallet isn't ready */}
        {wallet?.isLive && !wallet.hasCollateral && !done && (
          <div className="flex items-center justify-between gap-2 rounded-control border border-accent-amber bg-canvas p-3">
            <span className="type-body text-[12px] text-ink-secondary">
              Preprod collateral missing — set up 5 tADA collateral in Wallet first.
            </span>
            <Button variant="outline" className="h-8 px-2.5 text-[12px]" onClick={() => openWalletModal()}>
              Wallet
            </Button>
          </div>
        )}

        {/* Fee ledger */}
        <dl className="flex flex-col gap-2.5 text-[13px]">
          <div className="flex items-baseline justify-between">
            <dt className="type-body text-ink-secondary">Cardano network fee (~0.18 tADA)</dt>
            <dd className="type-data text-ink-primary">{formatAda(NETWORK_FEE_ADA)}</dd>
          </div>
          <div className="flex items-baseline justify-between">
            <dt className="type-body text-ink-secondary">Privacy check (Free · Sponsored)</dt>
            <dd className="type-data text-status-green">Free</dd>
          </div>
          {item.listingId && (
            <div className="flex items-baseline justify-between">
              <dt className="type-body text-ink-secondary">Organizer royalty ({item.royaltyPct}%)</dt>
              <dd className="type-data text-ink-muted">Included</dd>
            </div>
          )}
        </dl>

        {/* 4-step transaction stepper */}
        <ol className="flex flex-col gap-2 border-t border-subtle pt-4" aria-live="polite">
          {STEPS.map((label, i) => {
            const complete = done || i < step;
            const active = !done && !errorMsg && i === step;
            return (
              <li key={label} className="flex items-center gap-3">
                <span
                  className={cx(
                    "flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[12px]",
                    complete && "border-status-green bg-status-green text-ink-on-bright",
                    active && "border-accent-orange text-accent-orange",
                    !complete && !active && "border-subtle text-ink-muted",
                  )}
                >
                  {complete ? (
                    <Check size={13} strokeWidth={2.5} />
                  ) : active ? (
                    <LoaderCircle size={13} className="animate-spin" />
                  ) : (
                    i + 1
                  )}
                </span>
                <span
                  className={cx(
                    "type-body",
                    complete && "text-ink-primary",
                    active && "font-medium text-ink-primary",
                    !complete && !active && "text-ink-muted",
                  )}
                >
                  {label}
                </span>
              </li>
            );
          })}
        </ol>

        {errorMsg && (
          <div role="alert" className="flex flex-col gap-2 rounded-control border border-status-red bg-canvas p-3 text-status-red">
            <div className="flex items-start gap-2">
              <TriangleAlert size={16} className="mt-0.5 shrink-0" />
              <span className="type-body text-[13px]">{errorMsg}</span>
            </div>
            <Button variant="outline" onClick={() => void runLiveOrPreviewCheckout(item, publicPermit)}>
              Retry transaction
            </Button>
          </div>
        )}

        {done && (
          <div className="flex flex-col gap-3 border-t border-subtle pt-4">
            <a
              href={explorerUrl}
              target="_blank"
              rel="noreferrer"
              className="type-data flex items-center gap-2 text-accent-blue hover:underline"
            >
              View tx on Cexplorer <ExternalLink size={14} />
              <span className="text-ink-muted">{txShort}</span>
            </a>
            <div className="flex gap-2">
              <Button variant="outline" onClick={onClose} className="flex-1">
                Close
              </Button>
              <a
                href="/passes"
                onClick={onClose}
                className="type-button flex h-11 flex-1 items-center justify-center rounded-control bg-accent-orange text-ink-on-bright hover:bg-accent-orange-hover md:h-10"
              >
                Open Passes
              </a>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
