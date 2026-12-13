"use client";

import { ChevronRight, LoaderCircle, ShieldAlert, Wallet } from "lucide-react";
import { useEffect, useState } from "react";
import { WALLETS, type WalletId } from "@/lib/data";
import { detectInstalledWallets } from "@/lib/cardano/wallet";
import { useStore } from "@/lib/store";
import { Badge, Button, Modal } from "./ui";

export function WalletModal() {
  const { wallet, walletModalOpen, closeWalletModal, connect, setupCollateral } = useStore();
  const [detected, setDetected] = useState<Record<WalletId, boolean>>({ lace: false, eternl: false, "1am": false });
  const [busyId, setBusyId] = useState<WalletId | null>(null);
  const [colBusy, setColBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!walletModalOpen) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDetected(detectInstalledWallets());
    setStatusMsg(null);
    setErrorMsg(null);
  }, [walletModalOpen]);

  const handleConnect = async (id: WalletId) => {
    setBusyId(id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await connect(id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not connect wallet.");
    } finally {
      setBusyId(null);
    }
  };

  const handleCollateral = async () => {
    setColBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const txHash = await setupCollateral();
      setStatusMsg(`5 tADA collateral submitted (${txHash.slice(0, 10)}…). Wait ~20s for confirmation.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Collateral setup failed.");
    } finally {
      setColBusy(false);
    }
  };

  return (
    <Modal open={walletModalOpen} onClose={closeWalletModal} title="Connect wallet">
      <div className="flex flex-col gap-3">
        <p className="type-body text-ink-secondary">
          Target network: Cardano Preprod. Your student pass checks run locally before checkout.
        </p>

        {wallet?.wrongNetwork && (
          <div role="alert" className="flex items-start gap-2 rounded-control border border-status-red bg-canvas p-3 text-status-red">
            <ShieldAlert size={16} className="mt-0.5 shrink-0" />
            <span className="type-body text-[13px] font-medium">Switch wallet to Cardano Preprod</span>
          </div>
        )}

        {wallet?.isLive && !wallet.wrongNetwork && wallet.hasCollateral == null && (
          <p role="alert" className="type-body text-[13px] text-ink-secondary">
            Couldn’t check your wallet funds. Select your Preprod wallet below to reconnect.
          </p>
        )}
        {wallet?.isLive && !wallet.wrongNetwork && wallet.hasCollateral === false && !statusMsg && (
          <div className="flex flex-col gap-2 rounded-control border border-accent-amber bg-canvas p-3">
            <p className="type-body text-[13px] text-ink-primary">
              No separate 5 tADA output found. Check the account and wait for wallet sync first. Setup creates a new output and costs a network fee.
            </p>
            <Button variant="outline" onClick={handleCollateral} disabled={colBusy}>
              {colBusy && <LoaderCircle size={15} className="animate-spin" />}
              Set up 5 tADA collateral
            </Button>
          </div>
        )}

        <div className="flex flex-col gap-2">
          {WALLETS.map((w) => {
            const isDetected = detected[w.id];
            const isBusy = busyId === w.id;
            return (
              <button
                key={w.id}
                onClick={() => void handleConnect(w.id)}
                disabled={Boolean(busyId)}
                className="flex min-h-[56px] items-center justify-between rounded-control border border-field bg-canvas px-4 py-3 text-left text-ink-primary transition-colors enabled:hover:border-strong enabled:hover:bg-elevated disabled:cursor-wait disabled:border-subtle disabled:bg-elevated disabled:text-ink-secondary"
              >
                <span className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-badge border border-subtle bg-surface text-ink-primary">
                    {isBusy ? <LoaderCircle size={17} className="animate-spin" /> : <Wallet size={18} />}
                  </span>
                  <span className="flex flex-col">
                    <span className="type-section flex flex-wrap items-center gap-2 text-[15px]">
                      {w.name}
                      {isDetected && <Badge tone="green">Detected</Badge>}
                    </span>
                    <span className="type-data text-ink-muted">
                      {isDetected ? "CIP-30 Preprod extension" : "Preview fallback"}
                    </span>
                  </span>
                </span>
                <ChevronRight size={16} className="text-ink-muted" />
              </button>
            );
          })}
        </div>

        {statusMsg && <p className="type-body text-[13px] text-status-green">{statusMsg}</p>}
        {errorMsg && <p className="type-body text-[13px] text-status-red">{errorMsg}</p>}
      </div>
    </Modal>
  );
}
