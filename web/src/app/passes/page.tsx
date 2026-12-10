"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { GateQrModal } from "@/components/GateQrModal";
import { ReceiptModal } from "@/components/ReceiptModal";
import { ResellModal } from "@/components/ResellModal";
import { TicketStub } from "@/components/TicketStub";
import { EmptyState, Tabs } from "@/components/ui";
import type { Pass, PassStatus } from "@/lib/data";
import { useStore } from "@/lib/store";

export default function PassesPage() {
  const { passes, session, hydrated, getEvent, keepPass } = useStore();
  const [tab, setTab] = useState<PassStatus>("active");
  const [qrPass, setQrPass] = useState<Pass | null>(null);
  const [resellPass, setResellPass] = useState<Pass | null>(null);
  const [receiptPass, setReceiptPass] = useState<Pass | null>(null);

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
                  onShowQr={() => setQrPass(p)}
                  onResell={() => setResellPass(p)}
                  onKeep={() => {
                    keepPass(p.id);
                    setTab("active");
                  }}
                  onViewReceipt={() => setReceiptPass(p)}
                />
              );
            })}
          </div>
        )}
      </div>

      <GateQrModal pass={qrPass} event={qrPass ? (getEvent(qrPass.eventId) ?? null) : null} onClose={() => setQrPass(null)} />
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
