"use client";

import { ArrowRight } from "lucide-react";
import { WALLETS } from "@/lib/data";
import { useStore } from "@/lib/store";
import { Modal } from "./ui";

const MONOGRAM: Record<string, string> = { lace: "L", "1am": "1", eternl: "E" };

export function WalletModal() {
  const { walletModalOpen, closeWalletModal, connect } = useStore();
  return (
    <Modal open={walletModalOpen} onClose={closeWalletModal} title="Connect wallet" width="max-w-[400px]">
      <p className="type-body mb-4 text-ink-secondary">Pick a wallet on Cardano Preprod. Demo mode connects instantly.</p>
      <ul className="flex flex-col gap-2">
        {WALLETS.map((w) => (
          <li key={w.id}>
            <button
              onClick={() => connect(w.id)}
              className="group flex w-full items-center gap-3 rounded-control border border-subtle bg-surface p-3 text-left transition-colors hover:border-strong"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-strong bg-canvas font-display text-[16px] font-bold text-ink-primary">
                {MONOGRAM[w.id]}
              </span>
              <span className="flex flex-1 flex-col">
                <span className="type-section text-[14px]">{w.name}</span>
                <span className="type-micro normal-case tracking-normal text-ink-muted">{w.detail}</span>
              </span>
              <ArrowRight size={16} className="text-ink-muted group-hover:text-ink-primary" />
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
