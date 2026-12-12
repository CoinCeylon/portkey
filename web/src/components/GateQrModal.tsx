"use client";

import { LoaderCircle, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { activateGateSession, buildRotatingQrPayload, type ActiveGateSession } from "@/lib/cardano/gate-session";
import { randomHex, type EventItem, type Pass } from "@/lib/data";
import { useStore } from "@/lib/store";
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
  const { wallet } = useStore();
  const [gateSession, setGateSession] = useState<ActiveGateSession | null>(null);
  const [activating, setActivating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(ROTATION_SECONDS);
  const [payload, setPayload] = useState("");

  useEffect(() => {
    if (!pass) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setGateSession(null);
    setActivating(false);
    setErrorMsg(null);
    setSecondsLeft(ROTATION_SECONDS);
    setPayload("");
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

  // Keep screen awake while live QR is displayed.
  useEffect(() => {
    if (!pass || !gateSession) return;
    let wakeLock: { release: () => Promise<void> } | null = null;
    let released = false;
    const wl = (navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> } })
      .wakeLock;
    if (wl) {
      wl.request("screen")
        .then((sentinel) => {
          if (released) {
            void sentinel.release().catch(() => {});
          } else {
            wakeLock = sentinel;
          }
        })
        .catch(() => {});
    }
    return () => {
      released = true;
      void wakeLock?.release().catch(() => {});
    };
  }, [pass, gateSession]);

  // Live 30-second rotation countdown.
  useEffect(() => {
    if (!pass || !gateSession) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          setPayload(buildRotatingQrPayload(gateSession, pass.tierId));
          return ROTATION_SECONDS;
        }
        return s - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [pass, gateSession]);

  if (!pass || !event) return null;

  const activate = async () => {
    setActivating(true);
    setErrorMsg(null);
    try {
      const assetId = (pass.assetId ?? randomHex(56)).toLowerCase();
      const sessionObj = await activateGateSession({
        assetId,
        eventId: event.id,
        wallet,
      });
      setGateSession(sessionObj);
      setPayload(buildRotatingQrPayload(sessionObj, pass.tierId));
      setSecondsLeft(ROTATION_SECONDS);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not sign gate session.");
    } finally {
      setActivating(false);
    }
  };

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
        {!gateSession ? (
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
            {errorMsg && (
              <div role="alert" className="mt-4 flex items-start gap-2 rounded-control border border-status-red bg-canvas p-3 text-left text-status-red">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" />
                <span className="type-body text-[12px]">{errorMsg}</span>
              </div>
            )}
            <Button block className="mt-6" onClick={() => void activate()} disabled={activating}>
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
              <p className="type-body mt-3 text-center text-ink-secondary">
                {gateSession.isLiveCip8 ? "Signed CIP-8 session · Screenshots won't work" : "Screenshots won't work"}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
