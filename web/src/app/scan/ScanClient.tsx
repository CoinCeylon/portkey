"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { Badge, Button, EmptyState, SelectMenu, cx } from "@/components/ui";
import { ApiClientError, getScannerAssignmentsApi, type BackendScannerEvent } from "@/lib/api";
import { formatGateLabel } from "@/lib/data";
import { useStore } from "@/lib/store";
import { GateScanner } from "./GateScanner";

export function ScanClient() {
  const requestedId = useSearchParams().get("event");
  const { hydrated, session, backendAccountId, apiOnline } = useStore();
  if (!hydrated || (session && !backendAccountId && apiOnline)) {
    return (
      <div className="mx-auto w-full max-w-[560px] px-4 py-10">
        {hydrated
          ? <EmptyState title="Scanner sign-in required" body="Confirm your scanner account before opening the gate."
              action={<Link href="/login?role=scan&next=/scan" className="type-button text-accent-blue hover:underline">Sign in</Link>} />
          : <div className="h-96 rounded-control bg-surface" />}
      </div>
    );
  }
  if (!session || (session.role !== "scan" && session.role !== "host") || !backendAccountId) {
    return (
      <div className="mx-auto w-full max-w-[560px] px-4 py-12 md:px-6">
        <EmptyState title="Scanner sign-in required" body="An event owner or assigned door staff account can open the scanner."
          action={<div className="flex flex-wrap gap-3">
            <Link href="/login?role=scan&next=/scan" className="type-button text-accent-blue hover:underline">Sign in as Door Staff</Link>
            <Link href="/login?role=host&next=/scan" className="type-button text-accent-blue hover:underline">Sign in as Event Creator</Link>
          </div>} />
      </div>
    );
  }
  return <AssignedScanner key={JSON.stringify([backendAccountId, requestedId])} requestedId={requestedId} accountId={backendAccountId} />;
}

function AssignedScanner({ requestedId, accountId }: { requestedId: string | null; accountId: string }) {
  const { acceptStaffInvitation } = useStore();
  const [selectedId, setSelectedId] = useState(requestedId ?? "");
  const [refresh, setRefresh] = useState(0);
  const [assignments, setAssignments] = useState<{ events: BackendScannerEvent[]; redemptionEnabled?: boolean } | null>(null);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState("");
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const [inviteStatus, setInviteStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const scope = new AbortController();
    let current: AbortController | undefined;
    async function load() {
      current?.abort();
      const request = new AbortController();
      current = request;
      try {
        const result = await getScannerAssignmentsApi(AbortSignal.any([scope.signal, request.signal, AbortSignal.timeout(6_000)]));
        if (request.signal.aborted || scope.signal.aborted) return;
        if (result?.accountId !== accountId || !Array.isArray(result.events)) {
          throw new ApiClientError(401, "UNAUTHENTICATED", "Scanner account changed.");
        }
        setAssignments(result);
        setAvailabilityError(null);
      } catch (error) {
        if (request.signal.aborted || scope.signal.aborted) return;
        if (error instanceof ApiClientError && error.code === "SCANNER_FORBIDDEN") {
          setAssignments({ events: [] });
          setAvailabilityError(null);
        } else {
          setAssignments(null);
          setAvailabilityError(error instanceof ApiClientError && error.status === 401
            ? "Scanner sign-in expired. Sign in again to continue." : "Scanner assignments are unavailable.");
        }
      }
    }
    void load();
    window.addEventListener("focus", load);
    return () => { scope.abort(); window.removeEventListener("focus", load); };
  }, [accountId, refresh]);

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteToken.trim() || inviteSubmitting) return;
    setInviteSubmitting(true);
    setInviteStatus(null);
    try {
      const accepted = await acceptStaffInvitation(inviteToken);
      setSelectedId(accepted.eventId);
      setInviteToken("");
      setInviteStatus({ ok: true, text: "Invitation accepted." });
      setRefresh((value) => value + 1);
    } catch (error) {
      setInviteStatus({ ok: false, text: error instanceof Error ? error.message : "Could not accept invitation." });
    } finally {
      setInviteSubmitting(false);
    }
  }

  const events = assignments?.events ?? [];
  const active = selectedId ? events.find((event) => event.id === selectedId) : events[0];
  const denied = !!selectedId && !!assignments && !active;
  return (
    <div className="mx-auto flex w-full max-w-[1168px] flex-col items-center px-4 pb-16 pt-5 md:px-6 md:pt-8">
      {events.length > 0 && (
        <div className="flex w-full max-w-[560px] flex-col gap-3 border-b border-subtle pb-4">
          <SelectMenu ariaLabel="Select authorized event to scan" value={active?.id ?? ""}
            options={[...(!active ? [{ value: "", label: "Select an authorized event" }] : []),
              ...events.map((event) => ({ value: event.id, label: event.title }))]}
            onChange={setSelectedId} />
          {active && <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="type-body flex items-center gap-1.5 text-[12px] text-ink-secondary">
              <ShieldCheck size={14} className="text-status-green" />
              {active.authorisedAs === "owner" ? "Event creator" : "Authorized staff"} · {formatGateLabel(active.gate)}
            </span>
            <Badge tone="green">Verified access</Badge>
          </div>}
        </div>
      )}

      {(availabilityError || denied || !events.length) && (
        <section className="w-full max-w-[560px] rounded-control border border-subtle bg-surface p-4" role="status">
          <div className="flex items-center gap-2">
            <ShieldAlert size={18} className="text-accent-amber" />
            <h1 className="type-section">{availabilityError ?? (denied ? "The requested event is outside your scanner access"
              : assignments ? "No events assigned to scan" : "Checking scanner assignments…")}</h1>
          </div>
          {availabilityError && <div className="mt-2 flex items-center gap-4">
            <Button variant="outline" onClick={() => setRefresh((value) => value + 1)}>Retry</Button>
            <Link href="/login?role=scan&next=/scan" className="type-button text-accent-blue hover:underline">Sign in</Link>
          </div>}
        </section>
      )}

      <details className="mt-4 w-full max-w-[560px] rounded-control border border-subtle bg-surface p-3.5">
        <summary className="type-button cursor-pointer text-ink-primary">Accept a staff invitation token</summary>
        <form onSubmit={handleInvite} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input aria-label="Staff invitation token" type="text" value={inviteToken} onChange={(e) => setInviteToken(e.target.value)}
            placeholder="Paste invitation token" className="h-11 min-w-0 flex-1 rounded-control border border-field bg-canvas px-3 font-mono text-[14px] text-ink-primary focus:border-strong md:h-10" />
          <Button type="submit" disabled={inviteSubmitting || !inviteToken.trim()}>{inviteSubmitting ? "Applying…" : "Accept"}</Button>
        </form>
        {inviteStatus && <p role="status" className={cx("type-body mt-2 text-[13px]", inviteStatus.ok ? "text-status-green" : "text-status-red")}>{inviteStatus.text}</p>}
      </details>

      {active && <GateScanner key={JSON.stringify([accountId, active.id, active.gate])}
        scope={{ accountId, eventId: active.id, gate: active.gate }} redemptionEnabled={assignments?.redemptionEnabled} />}
    </div>
  );
}
