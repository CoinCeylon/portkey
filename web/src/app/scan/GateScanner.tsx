"use client";

import jsQR from "jsqr";
import { Camera, VideoOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { GATE_QR_MAX_BYTES } from "@sdk/gate-qr.ts";
import type { GateCheckInInfo } from "@shared/gate-checkin.ts";
import { Button, SelectMenu } from "@/components/ui";
import { ApiClientError } from "@/lib/api";
import { gateClock } from "@/lib/cardano/gate-session";
import { checkInError, checkInLabel, createReservationRequest, isAmbiguousReservation, loadCheckInRecovery, pollCheckIn,
  pastedQrExpiry, pastedQrSeconds, rememberCheckIn, reserveCheckIn, saveCheckInRecovery, type Recovery, type ScannerScope } from "@/lib/gate-check-in";

function recoveryStorage() {
  try { return window.localStorage; } catch { return undefined; }
}

type Tracking = { id: string; previous: boolean; revision: number };

export function GateScanner({ scope, redemptionEnabled }: { scope: ScannerScope; redemptionEnabled?: boolean }) {
  const { accountId, eventId, gate } = scope;
  const [recovery, setRecovery] = useState(() => loadCheckInRecovery(recoveryStorage(), scope));
  const recoveryRef = useRef(recovery);
  const [tracking, setTracking] = useState<Tracking | null>(() =>
    recovery.ids[0] ? { id: recovery.ids[0], previous: true, revision: 0 } : null);
  const [record, setRecord] = useState<GateCheckInInfo | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pollNotice, setPollNotice] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState(false);
  const [manual, setManual] = useState("");
  const expiry = pastedQrExpiry(manual, eventId);
  const [timing, setTiming] = useState<{ expiry: number; seconds: number | null } | null>(null);
  const checkingTime = expiry !== null && timing?.expiry !== expiry;
  const seconds = timing?.expiry === expiry ? timing.seconds : null;
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [request] = useState(createReservationRequest);
  const polling = useRef<AbortController | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => () => request.cancel(), [request]);

  useEffect(() => {
    if (expiry === null) return;
    const controller = new AbortController();
    let timer: number | undefined;
    void gateClock(controller.signal).then(now => {
      const tick = () => {
        if (controller.signal.aborted) return;
        const time = now();
        const seconds = pastedQrSeconds(expiry, time);
        setTiming({ expiry, seconds });
        if (seconds > 0) timer = window.setTimeout(tick, expiry - time - (seconds - 1) * 1000);
      };
      tick();
    }).catch(() => {
      // If time sampling fails, leave the authoritative check to the scanner API.
      if (!controller.signal.aborted) setTiming({ expiry, seconds: null });
    });
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [expiry]);

  function replaceManual(text: string) {
    if (pastedQrExpiry(text, eventId) !== expiry) setTiming(null);
    setManual(text);
    setNotice(null);
  }

  const saveRecovery = useCallback((next: Recovery) => {
    recoveryRef.current = next;
    setRecovery(next);
    setStorageWarning(!saveCheckInRecovery(recoveryStorage(), { accountId, eventId, gate }, next));
  }, [accountId, eventId, gate]);

  const submit = useCallback((raw: string) => {
    void request.run(async (lifetime) => {
      polling.current?.abort();
      setCameraOn(false);
      setSubmitting(true);
      setDuplicate(false);
      setNotice(null);
      setPollNotice(null);
      setTracking(null);
      setRecord(null);
      saveRecovery({ ...recoveryRef.current, uncertain: true });
      try {
        const result = await reserveCheckIn({ accountId, eventId, gate }, raw,
          AbortSignal.any([lifetime, AbortSignal.timeout(10_000)]));
        if (lifetime.aborted) return;
        const reservation = result.reservation;
        setManual("");
        setDuplicate(result.kind === "duplicate");
        saveRecovery(rememberCheckIn(recoveryRef.current, reservation?.checkInId));
        if (reservation) {
          setRecord(reservation);
          setTracking({ id: reservation.checkInId, previous: result.kind === "duplicate", revision: 0 });
        }
      } catch (error) {
        if (lifetime.aborted) return;
        if (!isAmbiguousReservation(error)) saveRecovery(rememberCheckIn(recoveryRef.current));
        if (error instanceof ApiClientError && error.code === "GATE_QR_EXPIRED") {
          setManual(previous => previous === raw ? "" : previous);
        }
        setNotice(checkInError(error));
      } finally {
        if (!lifetime.aborted) setSubmitting(false);
      }
    });
  }, [accountId, eventId, gate, request, saveRecovery]);

  useEffect(() => {
    if (!tracking) return;
    const controller = new AbortController();
    polling.current = controller;
    void pollCheckIn({ accountId, eventId, gate }, tracking.id, {
      signal: controller.signal,
      onUpdate(status) {
        if (!controller.signal.aborted) {
          setRecord(status);
          setPollNotice(null);
        }
      },
      onUnavailable(message) {
        if (!controller.signal.aborted) setPollNotice(message);
      },
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiClientError && [401, 403, 404].includes(error.status)) setRecord(null);
      setPollNotice(checkInError(error));
    });
    return () => {
      controller.abort();
      if (polling.current === controller) polling.current = null;
    };
  }, [accountId, eventId, gate, tracking]);

  useEffect(() => {
    if (!cameraOn) return;
    let cancelled = false;
    let stream: MediaStream | undefined;
    let frame = 0;
    let lastRead = 0;
    const video = videoRef.current;
    const canvas = canvasRef.current;

    function stopCamera() {
      window.cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      if (video) video.srcObject = null;
    }
    function unavailable() {
      if (cancelled) return;
      stopCamera();
      setCameraOn(false);
      setCameraError("Camera unavailable. Allow camera access or paste the QR text below.");
    }
    function onVisibilityChange() {
      if (!document.hidden) return;
      cancelled = true;
      stopCamera();
      setCameraOn(false);
    }
    function scan(time: number) {
      if (cancelled || !video || !canvas) return;
      try {
        if (time - lastRead >= 120 && video.readyState >= video.HAVE_CURRENT_DATA && video.videoWidth && video.videoHeight) {
          lastRead = time;
          const width = Math.min(video.videoWidth, 640);
          const height = Math.round(video.videoHeight * width / video.videoWidth);
          if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (!context) return unavailable();
          context.drawImage(video, 0, 0, width, height);
          const image = context.getImageData(0, 0, width, height);
          const decoded = jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" });
          if (decoded?.data) {
            stopCamera();
            submit(decoded.data);
            return;
          }
        }
        frame = window.requestAnimationFrame(scan);
      } catch {
        unavailable();
      }
    }

    async function startCamera() {
      try {
        if (!video || !canvas || !navigator.mediaDevices?.getUserMedia) throw new Error("Camera unavailable");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (cancelled) return stopCamera();
        video.srcObject = stream;
        await video.play();
        if (!cancelled) frame = window.requestAnimationFrame(scan);
      } catch {
        unavailable();
      }
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    void startCamera();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stopCamera();
    };
  }, [cameraOn, submit]);

  const isPrevious = duplicate || tracking?.previous;
  const confirmation = record?.state === "redemption_confirmed" ? record.confirmation : undefined;
  return (
    <section className="mt-5 flex w-full max-w-[560px] flex-col items-center gap-4">
      {redemptionEnabled !== true && <p role="status" className="type-body w-full rounded-control border border-subtle bg-surface p-3 text-[13px] text-ink-secondary">
        {redemptionEnabled === false ? "Blockchain redemption is disabled. New reservations will stay pending until the worker is enabled."
          : "Blockchain redemption availability could not be verified."}
      </p>}
      <div className="relative flex aspect-square w-full max-w-[340px] items-center justify-center overflow-hidden rounded-control border border-subtle bg-surface sm:max-w-[380px]">
        <video ref={videoRef} muted playsInline aria-label="Gate QR camera preview"
          className={`absolute inset-0 h-full w-full object-cover ${cameraOn ? "" : "hidden"}`} />
        <canvas ref={canvasRef} hidden />
        <span aria-hidden className="pointer-events-none absolute left-5 top-5 z-10 h-7 w-7 border-l-2 border-t-2 border-ink-primary" />
        <span aria-hidden className="pointer-events-none absolute right-5 top-5 z-10 h-7 w-7 border-r-2 border-t-2 border-ink-primary" />
        <span aria-hidden className="pointer-events-none absolute bottom-5 left-5 z-10 h-7 w-7 border-b-2 border-l-2 border-ink-primary" />
        <span aria-hidden className="pointer-events-none absolute bottom-5 right-5 z-10 h-7 w-7 border-b-2 border-r-2 border-ink-primary" />
        {cameraOn ? <Button variant="outline" className="absolute bottom-5 z-20 bg-surface" onClick={() => setCameraOn(false)}>Stop camera</Button> : (
          <Button variant="outline" disabled={submitting} onClick={() => { setCameraError(null); setCameraOn(true); }}>
            {cameraError ? <VideoOff size={16} /> : <Camera size={16} />}Start camera
          </Button>
        )}
      </div>
      {cameraError && <p role="status" className="type-body text-[13px] text-ink-secondary">{cameraError}</p>}

      <form className="w-full rounded-control border border-subtle bg-surface p-4" onSubmit={(e) => {
        e.preventDefault();
        if (expiry !== null && !checkingTime && seconds !== 0) submit(manual);
      }}>
        <label className="type-button block" htmlFor="gate-qr-text">Paste QR text</label>
        <textarea id="gate-qr-text" rows={2} maxLength={GATE_QR_MAX_BYTES + 1} value={manual} disabled={submitting}
          onChange={e => replaceManual(e.target.value)}
          onPaste={e => {
            e.preventDefault();
            replaceManual(e.clipboardData.getData("text/plain").slice(0, GATE_QR_MAX_BYTES + 1));
          }}
          autoComplete="off" spellCheck={false} className="mt-2 w-full rounded-control border border-field bg-canvas p-2 font-mono text-[13px] text-ink-primary focus:border-strong" />
        {manual && !submitting && (
          <p className={`type-body mt-2 text-[13px] ${expiry === null || seconds === 0 ? "text-status-red" : "text-ink-secondary"}`}>
            {expiry === null ? "Paste the complete Portkey QR for this event."
              : checkingTime ? "Checking QR time…"
              : seconds === 0 ? "This copy expired. Copy the new QR from the pass and paste it here."
              : seconds === null ? "The server will check expiry when you submit."
              : `This copy expires in ${seconds}s.${seconds <= 10 ? " Use a fresh copy to allow time for verification." : ""}`}
          </p>
        )}
        <Button type="submit" disabled={submitting || expiry === null || checkingTime || seconds === 0} className="mt-2">
          {submitting ? "Reserving…" : "Reserve check-in"}
        </Button>
      </form>

      {(notice || recovery.uncertain || duplicate || tracking) && (
        <div className="w-full rounded-control border border-subtle bg-surface p-4" aria-live="polite">
          {notice && <p className="type-body text-status-red">{notice}</p>}
          {recovery.uncertain && <p className="type-body text-ink-secondary">{submitting ? "Checking ticket eligibility…"
            : "Reservation outcome unknown. Scan the attendee’s current QR again to recover a reservation if one exists."}</p>}
          {duplicate && <h2 className="type-section">Ticket already reserved</h2>}
          {tracking && <>
            {isPrevious && <p className="type-micro text-ink-secondary">Previous reservation</p>}
            <h2 className="type-section">{record ? checkInLabel(record) : "Checking reservation status…"}</h2>
            <p className="type-data mt-1 break-all text-ink-secondary">Check-in {tracking.id}</p>
            {record?.transactionId && <p className="type-data mt-1 break-all text-ink-secondary">Cardano transaction {record.transactionId}</p>}
            {confirmation && <p className="type-data mt-1 break-all text-ink-secondary">
              {confirmation.confirmations} confirmations · Block {confirmation.blockHeight} · {confirmation.blockHash}
            </p>}
            {pollNotice && <p className="type-body mt-2 text-ink-secondary">{pollNotice}</p>}
            <Button variant="outline" className="mt-3" onClick={() => {
              polling.current?.abort();
              setRecord(null);
              setPollNotice(null);
              setTracking({ ...tracking, revision: tracking.revision + 1 });
            }}>Check status</Button>
          </>}
          {(isPrevious || confirmation) && <p className="type-body mt-2 text-ink-secondary">
            {isPrevious ? "This is a recorded reservation. It gives no permission for another entry." : "Physical entry is a separate staff decision."}
          </p>}
        </div>
      )}

      {recovery.ids.length > 0 && <div className="w-full">
        <SelectMenu ariaLabel="Recover recent check-in" value={tracking?.id ?? ""}
          options={[{ value: "", label: "Recent check-ins" }, ...recovery.ids.map((id) => ({ value: id, label: id }))]}
          onChange={(id) => {
            polling.current?.abort();
            setNotice(null);
            setPollNotice(null);
            setDuplicate(false);
            setRecord(null);
            setTracking(id ? { id, previous: true, revision: 0 } : null);
          }} />
      </div>}
      {storageWarning && <p role="status" className="type-body w-full text-ink-secondary">Browser storage is unavailable. Keep the check-in ID for staff records.</p>}
    </section>
  );
}
