"use client";

import { LoaderCircle, ShieldCheck, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { randomHex, type EventItem, type Pass } from "@/lib/data";
import { Badge, Button, MicroLabel } from "./ui";

const ROTATION_SECONDS = 30;

export function GateQrModal({
  pass,
  event,
  onClose,
}: {
  pass: Pass | null;
  event: EventItem | null;
  onClose: () => void;
}) {
  const [activated, setActivated] = useState(false);
  const [activating, setActivating] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(ROTATION_SECONDS);
  const [nonce, setNonce] = useState("init");

  // Reset state whenever a pass is opened.
  useEffect(() => {
    if (!pass) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActivated(false);
    setActivating(false);
    setSecondsLeft(ROTATION_SECONDS);
    setNonce("init");
  }, [pass]);

  // Lock body scroll and close on Escape.
  useEffect(() => {
    if (!pass) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [pass, onClose]);

  // Live 30-second rotation countdown.
  useEffect(() => {
    if (!pass || !activated) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          setNonce(randomHex(16));
          return ROTATION_SECONDS;
        }
        return s - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [pass, activated]);

  if (!pass || !event) return null;

  const activate = () => {
    setActivating(true);
    window.setTimeout(() => {
      setNonce(randomHex(16));
      setSecondsLeft(ROTATION_SECONDS);
      setActivating(false);
      setActivated(true);
    }, 450);
  };

  const payload = JSON.stringify({
    passId: pass.id,
    eventId: event.id,
    tier: pass.tierId,
    nonce,
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Gate QR for ${event.title}`}
      className="fixed inset-0 z-50 flex flex-col bg-canvas"
    >
      {/* Top header */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-subtle bg-surface px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="type-section truncate">{event.shortTitle}</span>
          <Badge tone="amber">{pass.tierName}</Badge>
          <span className="type-micro hidden text-ink-muted sm:inline">#{pass.id}</span>
        </div>
        <Button variant="outline" className="h-9 px-3 md:h-9" onClick={onClose}>
          <X size={16} />
          Close
        </Button>
      </header>

      {/* Main centered area */}
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-4 sm:py-8">
        {!activated ? (
          <div className="flex w-full max-w-[360px] flex-col items-center rounded-control border border-subtle bg-surface p-6 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-control border border-strong bg-elevated text-accent-orange">
              <ShieldCheck size={22} />
            </span>
            <MicroLabel className="mt-4 text-ink-secondary">{event.dateLabel}</MicroLabel>
            <h2 className="type-card-title mt-2">{event.title}</h2>
            <p className="type-body mt-1 text-[13px] text-ink-secondary">{event.venue}</p>
            <p className="type-body mt-4 text-ink-secondary">
              Sign once in your wallet to start a 15-minute live gate session.
            </p>
            <Button block className="mt-6" onClick={activate} disabled={activating}>
              {activating && <LoaderCircle size={16} className="animate-spin" />}
              Activate QR
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-center">
            <div className="mb-4 text-center">
              <MicroLabel className="text-ink-secondary">{event.dateLabel}</MicroLabel>
              <h2 className="type-card-title mt-1">{event.title}</h2>
              <p className="type-data mt-1 text-ink-muted">
                {pass.tierName} · #{pass.id}
              </p>
            </div>

            {/* Pure white QR card — minimum 20px quiet zone padding (p-5 = 20px), zero text inside */}
            <div className="rounded-control border border-strong bg-qr-paper p-5 sm:p-6">
              <QRCodeSVG
                value={payload}
                size={232}
                bgColor="#FFFFFF"
                fgColor="#141413"
                level="M"
                marginSize={0}
              />
            </div>

            {/* Countdown bar & timer strictly OUTSIDE the white box */}
            <div className="mt-4 w-[272px] sm:w-[280px]">
              <div className="h-1 w-full bg-subtle">
                <div
                  className="h-full bg-accent-orange transition-[width] duration-300 ease-linear"
                  style={{ width: `${(secondsLeft / ROTATION_SECONDS) * 100}%` }}
                />
              </div>
              <div className="mt-3 flex items-center justify-between">
                <span className="type-data text-ink-primary">Refreshes in {secondsLeft}s</span>
                <span className="type-micro flex items-center gap-1.5 text-status-green">
                  <span className="h-1.5 w-1.5 rounded-full bg-status-green" aria-hidden />
                  Live
                </span>
              </div>
              <p className="type-body mt-3 text-center text-ink-secondary">Screenshots won&apos;t work</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
