"use client";

import { LoaderCircle, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useCallback, useEffect, useRef, useState } from "react";
import { GATE_QR_SLOT_MS } from "@sdk/gate-qr.ts";
import { revokeGateSessionApi } from "@/lib/api";
import { activateGateSession, copyGateQr, gateAdmissionNotice, renderGateQr, verifyActiveGateSession, type ActiveGateSession } from "@/lib/cardano/gate-session";
import { openCip30Wallet } from "@/lib/cardano/wallet";
import type { EventItem, Pass } from "@/lib/data";
import { useStore } from "@/lib/store";
import { Badge, Button, MicroLabel } from "./ui";

type ModalProps = { pass: Pass | null; event: EventItem | null; onClose: () => void };

export function GateQrModal({ pass, event, onClose }: ModalProps) {
  const { backendAccountId, session, wallet, cardanoConfig } = useStore();
  if (!pass || !event || pass.eventId !== event.id) return null;
  const scope = JSON.stringify([backendAccountId, session?.role, wallet?.id, wallet?.addressHex, wallet?.pkh,
    wallet?.isLive, wallet?.wrongNetwork, cardanoConfig?.enabled, cardanoConfig?.destinationGenesisHash,
    cardanoConfig?.policyId, pass.assetId, pass.eventId, pass.tierId, pass.status, pass.chainTicket?.extra?.status,
    event.startsAt, event.admissionOpensAt, event.endsAt]);
  return <GateQrDialog key={scope} pass={pass} event={event} onClose={onClose} />;
}

function GateQrDialog({ pass, event, onClose }: { pass: Pass; event: EventItem; onClose: () => void }) {
  const { backendAccountId, session, wallet, cardanoConfig } = useStore();
  const [active, setActive] = useState<ActiveGateSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const notice = gateAdmissionNotice(event, now);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const boundary = [Date.parse(event.admissionOpensAt ?? event.startsAt ?? ""), Date.parse(event.endsAt ?? "")].find(time => time > now);
    if (boundary === undefined) return;
    const timer = window.setTimeout(refresh, Math.min(2_147_483_647, Math.max(0, boundary - Date.now())));
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [event.startsAt, event.admissionOpensAt, event.endsAt, now]);
  const blocked = session?.role !== "attendee" || !backendAccountId ? "Sign in to your attendee account to activate this ticket."
    : !wallet?.isLive || wallet.wrongNetwork ? "Connect the ticket holder’s Cardano Preprod wallet."
    : !cardanoConfig?.enabled ? "The Cardano gate service is unavailable." : null;

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => () => { pending.current?.abort(); }, []);

  const endSession = useCallback((reason: string) => {
    setActive(null);
    setMessage(reason);
  }, []);

  async function activate() {
    if (pending.current || blocked || notice || !wallet || !cardanoConfig) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage(null);
    try {
      const result = await activateGateSession({
        pass, config: cardanoConfig, connected: wallet, openWallet: () => openCip30Wallet(wallet.id),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
      });
      if (!controller.signal.aborted) setActive(result);
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "Could not activate the gate session.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function revoke() {
    if (!active || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setActive(null);
    setBusy(true);
    setMessage(null);
    try {
      await revokeGateSessionApi(active.info.eventId, active.info.gateSessionId,
        AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]));
      if (!controller.signal.aborted) setMessage("Gate session revoked.");
    } catch {
      if (!controller.signal.aborted) setMessage("QR removed. The backend could not confirm revocation.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={`Gate QR for ${event.title}`} className="fixed inset-0 z-50 flex flex-col bg-canvas">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-subtle bg-surface px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="type-section truncate">{event.shortTitle}</span>
          <Badge tone="amber">{pass.tierName}</Badge>
          <span className="type-micro hidden text-ink-muted sm:inline">#{pass.id}</span>
        </div>
        <Button variant="outline" className="h-9 px-3 md:h-9" onClick={onClose}><X size={16} />Close</Button>
      </header>

      <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-4 sm:py-8">
        {!active || blocked ? (
          <div className="flex w-full max-w-[360px] flex-col items-center rounded-control border border-subtle bg-surface p-6 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-control border border-strong bg-elevated text-accent-orange"><ShieldCheck size={22} /></span>
            <MicroLabel className="mt-4 text-ink-secondary">{event.dateLabel}</MicroLabel>
            <h2 className="type-card-title mt-2">{event.title}</h2>
            <p className="type-body mt-1 text-[13px] text-ink-secondary">{event.venue}</p>
            <p role="status" className="type-body mt-4 text-ink-secondary">{notice ?? blocked ?? "Sign the gate challenge in your wallet to activate your QR."}</p>
            {!notice && message && (
              <div role="status" className="mt-4 flex items-start gap-2 rounded-control border border-subtle bg-canvas p-3 text-left text-ink-secondary">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" /><span className="type-body text-[12px]">{message}</span>
              </div>
            )}
            {notice ? (
              <Button block className="mt-6" variant="outline" onClick={onClose}>Back to passes</Button>
            ) : (
              <Button block className="mt-6" onClick={() => void activate()} disabled={busy || !!blocked}>
                {busy && <LoaderCircle size={16} className="animate-spin" />}Activate QR
              </Button>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center">
            <div className="mb-4 text-center">
              <MicroLabel className="text-ink-secondary">{event.dateLabel}</MicroLabel>
              <h2 className="type-card-title mt-1">{event.title}</h2>
              <p className="type-data mt-1 text-ink-muted">{pass.tierName} · #{pass.id}</p>
            </div>
            <RotatingGateQr active={active} onEnd={endSession} />
            <Button className="mt-4" variant="outline" onClick={() => void revoke()}>Revoke gate session</Button>
          </div>
        )}
      </div>
    </div>
  );
}

function RotatingGateQr({ active, onEnd }: { active: ActiveGateSession; onEnd: (reason: string) => void }) {
  const [display, setDisplay] = useState<{ qr: string; seconds: number } | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const copyRequest = useRef<AbortController | null>(null);

  async function copy() {
    if (!display || copyRequest.current || document.hidden) return;
    const request = new AbortController();
    copyRequest.current = request;
    setCopyStatus("Checking QR…");
    try {
      await copyGateQr(active, display.qr, AbortSignal.any([request.signal, AbortSignal.timeout(3_500)]), text => {
        if (document.hidden || !document.hasFocus()) throw new Error();
        return navigator.clipboard.writeText(text);
      });
      if (!request.signal.aborted) setCopyStatus("Copied. Paste at the gate before the code changes.");
    } catch {
      if (!request.signal.aborted) setCopyStatus("Could not copy. Check clipboard permission and try a fresh QR.");
    } finally {
      if (copyRequest.current === request) copyRequest.current = null;
    }
  }

  useEffect(() => {
    const lifetime = new AbortController();
    let timer: number | undefined;
    let checkTimer: number | undefined;
    let checking: AbortController | undefined;
    let visible = !document.hidden;
    let verified = visible;
    let generation = 0;
    let signing = false;
    let qr: Awaited<ReturnType<typeof renderGateQr>> = null;

    function clearQr() {
      generation++;
      qr = null;
      copyRequest.current?.abort();
      setCopyStatus("");
      setDisplay(null);
    }
    function end(reason: string) {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      checking?.abort();
      clearQr();
      onEnd(reason);
    }

    function tick() {
      if (lifetime.signal.aborted) return;
      const now = active.now();
      if (now >= active.info.expiresAtUnixMs) return end("The gate session expired. Activate a new QR.");
      if (qr && (now >= qr.expiresAtUnixMs || !verified || document.hidden)) clearQr();
      if (qr) setDisplay({ qr: qr.qr, seconds: Math.ceil((qr.expiresAtUnixMs - now) / 1000) });
      if (!qr && visible && verified && !document.hidden && !signing) {
        signing = true;
        const revision = generation;
        void renderGateQr(active, lifetime.signal).then((signed) => {
          if (lifetime.signal.aborted || revision !== generation || !verified || document.hidden ||
              !signed || signed.expiresAtUnixMs <= active.now()) return;
          qr = signed;
          setDisplay({ qr: signed.qr, seconds: Math.ceil((signed.expiresAtUnixMs - active.now()) / 1000) });
          window.clearTimeout(timer);
          timer = window.setTimeout(tick, Math.max(0, Math.min(250, signed.expiresAtUnixMs - active.now())));
        }).catch(() => end("Could not sign a fresh gate QR. Activate the session again.")).finally(() => { signing = false; });
      }
      timer = window.setTimeout(tick, Math.max(0, Math.min(250, (qr?.expiresAtUnixMs ?? active.info.expiresAtUnixMs) - now)));
    }

    async function check() {
      window.clearTimeout(checkTimer);
      checking?.abort();
      if (lifetime.signal.aborted || document.hidden) return;
      const current = new AbortController();
      checking = current;
      const deadline = window.setTimeout(() => {
        if (!current.signal.aborted) end("Gate session status is unavailable. Activate again when the service is back.");
      }, 3_500);
      const cancelDeadline = () => window.clearTimeout(deadline);
      current.signal.addEventListener("abort", cancelDeadline, { once: true });
      try {
        await verifyActiveGateSession(active, current.signal);
        if (!current.signal.aborted) {
          verified = true;
          checkTimer = window.setTimeout(() => void check(), 5_000);
        }
      } catch (error) {
        if (!current.signal.aborted) end(error instanceof Error ? error.message : "Gate session status is unavailable.");
      } finally {
        cancelDeadline();
      }
    }

    function visibilityChanged() {
      visible = !document.hidden;
      verified = false;
      clearQr();
      void check();
    }
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("focus", visibilityChanged);
    timer = window.setTimeout(tick, 0);
    checkTimer = window.setTimeout(() => void check(), 5_000);
    return () => {
      lifetime.abort();
      copyRequest.current?.abort();
      checking?.abort();
      window.clearTimeout(timer);
      window.clearTimeout(checkTimer);
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("focus", visibilityChanged);
    };
  }, [active, onEnd]);

  useEffect(() => {
    let stopped = false;
    let lock: WakeLockSentinel | undefined;
    void navigator.wakeLock?.request("screen").then((value) => {
      if (stopped) void value.release().catch(() => {});
      else lock = value;
    }).catch(() => {});
    return () => { stopped = true; void lock?.release().catch(() => {}); };
  }, []);

  return (
    <>
      <div className="flex aspect-square w-full max-w-[282px] items-center justify-center rounded-control border border-strong bg-qr-paper p-5 sm:p-6">
        {display ? <QRCodeSVG value={display.qr} size={232} className="h-auto w-full max-w-[232px]" bgColor="var(--color-qr-paper)" fgColor="var(--color-qr-ink)" level="M" marginSize={0} />
          : <span className="type-body text-qr-ink">Waiting for a fresh QR…</span>}
      </div>
      <div className="mt-4 w-full max-w-[280px]">
        <div className="h-1 w-full bg-subtle">
          <div className="h-full bg-accent-orange" style={{ width: `${(display?.seconds ?? 0) / (GATE_QR_SLOT_MS / 1000) * 100}%` }} />
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="type-data text-ink-primary">{display ? `QR valid for ${display.seconds}s` : "Verifying session"}</span>
          <span className="type-micro text-ink-secondary">Session ends {new Date(active.info.expiresAtUnixMs).toLocaleTimeString()}</span>
        </div>
        <Button className="mt-3" block variant="outline" disabled={!display} onClick={() => void copy()}>Copy QR payload</Button>
        <p role="status" className="type-body mt-2 text-center text-ink-secondary">
          {copyStatus || "Only share with gate staff. A copy can be scanned while valid."}
        </p>
      </div>
    </>
  );
}
