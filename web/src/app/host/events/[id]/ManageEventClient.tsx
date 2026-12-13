"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowLeft, Check, Copy, ExternalLink, LoaderCircle, Plus, ScanLine, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import { EventForm } from "@/components/EventForm";
import { Badge, Button, Modal, EmptyState, MicroLabel, Price, RulesStrip, SelectMenu } from "@/components/ui";
import {
  ApiClientError,
  getCardanoRegistryApi,
  getRegistrationProgressApi,
  retryRegistrationApi,
  type CardanoRegistryView,
} from "@/lib/api";
import { GATE_OPTIONS, formatGateLabel, type StaffRole } from "@/lib/data";
import { useStore } from "@/lib/store";
import { eventSales } from "@/lib/cardano/event-sales";
import { registrationLabels, requestRegistration } from "@/lib/cardano/event-registration";
import type { EventRegistrationProgress } from "@shared/event-registration.ts";

export function ManageEventClient() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  const {
    hydrated,
    session,
    apiOnline,
    cardanoConfig,
    wallet,
    openWalletModal,
    getEvent,
    canManageEvent,
    refreshEventManagement,
    addEventStaff,
    removeEventStaff,
    revokeInvitation,
    backendAccountId,
    eventsLoading,
    eventsError,
    refreshEvent,
    updateEvent,
    deleteDraft,
  } = useStore();

  const [staffName, setStaffName] = useState("");
  const [staffEmail, setStaffEmail] = useState("");
  const [gate, setGate] = useState<string>("gate-b");
  const [role, setRole] = useState<StaffRole>("scanner");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState<{ name: string; code: string; email: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [registration, setRegistration] = useState<EventRegistrationProgress | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const [pollFailed, setPollFailed] = useState(false);
  const [cardanoReg, setCardanoReg] = useState<CardanoRegistryView | null>(null);
  const [chainBusy, setChainBusy] = useState(false);
  const [chainError, setChainError] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [action, setAction] = useState<"visibility" | "delete" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lockUncertain, setLockUncertain] = useState(false);
  const event = getEvent(id);
  const ownerOnline = !!event?.fromApi && apiOnline && session?.role === "host" && backendAccountId === event.creatorId;

  useEffect(() => {
    if (ownerOnline) void refreshEventManagement(id);
  }, [id, ownerOnline, refreshEventManagement]);

  useEffect(() => {
    if (!ownerOnline || chainBusy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const job = await getRegistrationProgressApi(id, AbortSignal.timeout(10_000));
        if (!active) return;
        setRegistration(job);
        setPollFailed(false);
        // The worker reads both chains. Poll local SQLite while it works, then
        // independently require a live registry before displaying success.
        if (job && job.phase !== "confirmed" && job.phase !== "conflict") {
          timer = setTimeout(poll, 2_500);
          return;
        }
        const registry = await getCardanoRegistryApi(id);
        if (!active) return;
        setCardanoReg(registry);
        if (!registry || registry.state === "unavailable" || registry.state === "submitted" ||
            registry.state === "uncertain") timer = setTimeout(poll, 10_000);
        else if (registry.state === "confirmed") timer = setTimeout(poll, 60_000);
      } catch {
        if (!active) return;
        setPollFailed(true);
        timer = setTimeout(poll, 5_000);
      }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [id, ownerOnline, chainBusy, refreshCount]);

  if (!hydrated || eventsLoading || (!event && action === "delete")) {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-10 md:px-6">
        <div className="h-10 w-64 rounded-control bg-surface" />
      </div>
    );
  }

  if (!event) {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <EmptyState
          title={eventsError ? "Event unavailable" : "Event not found"}
          body={eventsError ?? "This event doesn't exist or was removed."}
          action={
            <Link href="/host" className="type-button text-accent-blue hover:underline">
              Back to Manage
            </Link>
          }
        />
      </div>
    );
  }

  if (session?.role !== "host") {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <div className="max-w-[480px]">
          <EmptyState
            title="Organizer sign in required"
            body="Sign in as the event creator to manage staff and scanner access."
            action={
              <Link
                href={`/login?role=host&next=/host/events/${event.id}`}
                className="type-button inline-flex h-11 items-center justify-center rounded-control bg-accent-orange px-4 text-ink-on-bright hover:bg-accent-orange-hover md:h-10"
              >
                Sign in as Event Organizer
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (!canManageEvent(event)) {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <div className="max-w-[540px] rounded-control border border-status-red bg-surface p-6">
          <div className="flex items-start gap-3">
            <ShieldAlert size={22} className="mt-0.5 shrink-0 text-status-red" />
            <div>
              <h1 className="type-card-title">Access denied</h1>
              <p className="type-body mt-2 text-ink-secondary">
                Only <span className="font-medium text-ink-primary">{event.creatorName}</span> (
                <span className="type-data">{event.creatorEmail}</span>) can manage{" "}
                <span className="font-medium text-ink-primary">{event.title}</span> or grant door scanner access.
              </p>
              <div className="mt-5 flex flex-wrap gap-3">
                <Link
                  href="/host"
                  className="type-button inline-flex h-10 items-center justify-center whitespace-nowrap rounded-control border border-strong px-4 text-center text-ink-primary hover:bg-elevated"
                >
                  Back to Manage
                </Link>
                <Link
                  href="/login?role=host"
                  className="type-button inline-flex h-10 items-center rounded-control bg-accent-orange px-4 text-ink-on-bright hover:bg-accent-orange-hover"
                >
                  Switch organizer account
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const sales = eventSales(event, ownerOnline && !pollFailed ? cardanoReg : null, cardanoConfig?.policyId);
  const totalSold = sales?.sold ?? "—";
  const registryStatus = cardanoReg?.eventId === event.id ? cardanoReg.state : "unavailable";
  const job = registration?.eventId === id ? registration : null;
  const frozen = event.settingsFrozen === true || !!job ||
    (registryStatus !== "unregistered" && registryStatus !== "unavailable");
  const canEdit = ownerOnline && !lockUncertain && event.settingsFrozen === false && !frozen;
  const canDelete = canEdit && event.visibility === "draft";
  const busy = !!action || chainBusy;

  const refreshLock = async () => {
    try {
      await refreshEvent(id);
      setLockUncertain(false);
    } catch {
      setLockUncertain(true);
    }
  };

  const closeEditor = (message: string | null) => {
    setEditing(false);
    setNotice(message);
    window.scrollTo(0, 0);
  };

  const handleFrozen = (message: string) => {
    closeEditor(null);
    setConfirmDelete(false);
    setActionError(message);
    setLockUncertain(true);
    void refreshLock();
  };

  const manage = async (operation: "visibility" | "delete") => {
    if (busy || !ownerOnline || (operation === "delete" && !canDelete)) return;
    setAction(operation);
    setNotice(null);
    setActionError(null);
    try {
      if (operation === "delete") {
        await deleteDraft(id);
        router.replace("/host");
        return;
      }
      const visibility = event.visibility === "listed" ? "draft" : "listed";
      await updateEvent(id, { visibility });
      setNotice(visibility === "listed" ? "Event published." : "Event moved to drafts.");
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "EVENT_SETTINGS_FROZEN") {
        handleFrozen(error.message);
      } else {
        setActionError(error instanceof Error ? error.message : "Could not update this event.");
      }
    }
    setAction(null);
  };

  if (editing && canEdit) {
    return (
      <EventForm key={id} event={event} onCancel={() => closeEditor(null)}
        onSaved={() => closeEditor("Event saved.")} onFrozen={handleFrozen} />
    );
  }

  const confirmed = registryStatus === "confirmed" && !!cardanoReg?.onChain && job?.phase !== "conflict";
  const conflict = registryStatus === "conflict" || job?.phase === "conflict";
  const processing = !!job && !confirmed && !conflict && job.phase !== "confirmed";
  const legacyAttempt = !job && (registryStatus === "submitted" || registryStatus === "uncertain");
  const registrationLabel = confirmed ? registrationLabels.confirmed : conflict ? registrationLabels.conflict :
    processing ? registrationLabels[job.phase] :
    registryStatus === "submitted" ? registrationLabels.cardano_finality :
    registryStatus === "uncertain" ? "Checking the original submission" :
    registryStatus === "unregistered" ? "Unregistered" : "Checking Cardano status";
  const startRegistration = async (retry: boolean) => {
    if (!ownerOnline || busy) return;
    setChainBusy(true);
    setChainError(null);
    try {
      const next = retry ? await retryRegistrationApi(id) : await requestRegistration(id, wallet, cardanoConfig);
      setRegistration(next);
      setCardanoReg(null);
    } catch (error) {
      setChainError(error instanceof Error ? error.message : "Wallet consent was cancelled or unavailable.");
    } finally {
      await refreshLock();
      setChainBusy(false);
    }
  };

  const totalSupply = event.tiers.reduce((s, t) => s + t.supply, 0);

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = staffName.trim();
    const cleanEmail = staffEmail.trim().toLowerCase();
    if (!cleanName || !cleanEmail.includes("@")) {
      setFormError("Enter the staff member's full name and email address.");
      return;
    }
    if (event.staff.some((s) => s.email.toLowerCase() === cleanEmail)) {
      setFormError("That email already has scanner access for this event.");
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const created = await addEventStaff(event.id, { name: cleanName, email: cleanEmail, gate, role });
      if (created) {
        setJustAdded({ name: created.name, code: created.accessCode, email: created.email });
        setStaffName("");
        setStaffEmail("");
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not add staff member.");
    } finally {
      setSubmitting(false);
    }
  };

  const copyCode = async (staffId: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      /* clipboard optional */
    }
    setCopiedId(staffId);
    window.setTimeout(() => setCopiedId((cur) => (cur === staffId ? null : cur)), 1500);
  };

  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 pb-16 pt-6 [overflow-wrap:anywhere] md:px-6 md:pt-8">
      <Link href="/host" className="type-button inline-flex min-h-10 items-center gap-2 text-ink-secondary hover:text-ink-primary">
        <ArrowLeft size={16} /> Manage
      </Link>

      {/* Event header */}
      <div className="mt-4 flex flex-col gap-4 border-b border-subtle pb-6 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="type-mono-micro uppercase text-ink-secondary">{event.dateLabel}</p>
            <Badge tone={event.visibility === "listed" ? "green" : "neutral"}>
              {event.visibility === "listed" ? "Listed publicly" : "Draft · Unlisted"}
            </Badge>
          </div>
          <h1 className="type-display mt-1.5">{event.title}</h1>
          <p className="type-body mt-1 text-ink-secondary">{event.venue}</p>
        </div>
        <div className="flex flex-wrap gap-2 xl:justify-end">
          <Button variant="outline" disabled={!canEdit || busy} onClick={() => {
            setActionError(null);
            setNotice(null);
            setEditing(true);
          }}>Edit Event</Button>
          {canDelete && (
            <Button variant="outline" disabled={busy} onClick={() => {
              setNotice(null);
              setActionError(null);
              setConfirmDelete(true);
            }}>
              <Trash2 size={14} /> Delete Draft
            </Button>
          )}
          <Button variant="outline" disabled={!ownerOnline || busy} onClick={() => void manage("visibility")}>
            {action === "visibility" ? "Saving…" : event.visibility === "listed" ? "Move to draft" : "Publish listing"}
          </Button>
          <Link
            href={`/events/${event.id}`}
            className="type-button inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-control border border-strong bg-surface px-4 text-center text-ink-primary hover:bg-elevated md:h-10"
          >
            Public page <ExternalLink size={14} className="shrink-0" />
          </Link>
          <Link
            href={`/scan?event=${event.id}`}
            className="type-button inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-control bg-accent-orange px-4 text-center text-ink-on-bright hover:bg-accent-orange-hover md:h-10"
          >
            <ScanLine size={16} className="shrink-0" /> Open Gate Scanner
          </Link>
        </div>
      </div>

      {frozen ? (
        <p className="type-body mt-4 text-ink-secondary">
          A registration request has locked event and ticket settings. Moving to draft only changes visibility.
        </p>
      ) : !canEdit && (
        <p className="type-body mt-4 text-ink-secondary">Editing requires a verified owner session and current registration status. Reload to retry.</p>
      )}
      {notice && <p role="status" className="type-body mt-4 text-status-green">{notice}</p>}
      {!confirmDelete && actionError && <p role="alert" className="type-body mt-4 text-status-red">{actionError}</p>}
      <Modal open={confirmDelete} title="Delete draft?" onClose={() => {
        if (!action) { setConfirmDelete(false); setActionError(null); }
      }}>
        <p className="type-body text-ink-secondary">
          Permanently delete <strong className="text-ink-primary">{event.title}</strong> and its ticket tiers?
          This cannot be undone.
        </p>
        {actionError && <p role="alert" className="type-body mt-3 text-status-red">{actionError}</p>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={() => {
            setConfirmDelete(false);
            setActionError(null);
          }}>Cancel</Button>
          <Button disabled={busy || !canDelete} onClick={() => void manage("delete")}>
            {action === "delete" ? "Deleting…" : "Delete permanently"}
          </Button>
        </div>
      </Modal>

      {/* Horizontal typographic ledger strip */}
      <section aria-label="Event ledger totals" className="mt-6 grid grid-cols-2 border-y border-strong bg-surface sm:grid-cols-4">
        <div className="border-b border-r border-subtle px-4 py-3.5 sm:border-b-0">
          <MicroLabel>Sold</MicroLabel>
          <p className="mt-1.5 font-mono text-[20px] font-bold tabular-nums text-ink-primary sm:text-[22px]">
            {totalSold} <span className="text-[13px] font-medium text-ink-muted">/ {totalSupply}</span>
          </p>
        </div>
        <div className="border-b border-subtle px-4 py-3.5 sm:border-b-0 sm:border-r">
          <MicroLabel>Primary Revenue</MicroLabel>
          <div className="mt-1.5">
            {sales ? <Price lkr={sales.revenueLkr} stacked primaryClassName="text-[18px] sm:text-[20px] font-bold" /> : "—"}
          </div>
        </div>
        <div className="border-r border-subtle px-4 py-3.5">
          <MicroLabel className="text-accent-amber">Resale Royalties</MicroLabel>
          <div className="mt-1.5">
            <Price lkr={event.royaltiesLkr} stacked primaryClassName="text-[18px] sm:text-[20px] font-bold text-accent-amber" />
          </div>
        </div>
        <div className="px-4 py-3.5">
          <MicroLabel>Checked In</MicroLabel>
          <p className="mt-1.5 font-mono text-[20px] font-bold tabular-nums text-ink-primary sm:text-[22px]">
            {event.checkedIn} <span className="text-[13px] font-medium text-ink-muted">/ {totalSold}</span>
          </p>
        </div>
      </section>

      {event.fromApi && (
        <p className="type-body mt-2 text-ink-secondary">
          {sales ? "Primary revenue shows gross ticket sales. Your wallet balance may differ." : "Waiting for confirmed sales on Cardano."}
          {sales && sales.sold > 0 && cardanoReg?.onChain && cardanoConfig?.explorerBaseUrl && (
            <a href={`${cardanoConfig.explorerBaseUrl}/tx/${cardanoReg.onChain.txHash}`} target="_blank" rel="noreferrer"
              className="ml-2 inline-flex items-center gap-1 text-accent-blue hover:underline">
              View latest ticket mint <ExternalLink size={13} />
            </a>
          )}
        </p>
      )}

      {/* Main grid: Gate Staff Access (left 7 cols) + Tiers & Rules (right 5 cols) */}
      <div className="mt-8 grid gap-6 lg:grid-cols-12">
        <section className="flex flex-col gap-5 rounded-control border border-subtle bg-surface p-5 sm:p-6 lg:col-span-7">
          <div>
            <h2 className="type-card-title">Gate staff &amp; scanner access</h2>
            <p className="type-body mt-1 text-ink-secondary">
              Only you (the event creator) and the authorized staff listed here can scan tickets for {event.shortTitle}.
            </p>
          </div>

          {/* Creator permission row */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-subtle bg-canvas p-4">
            <div className="min-w-0">
              <p className="type-section flex items-center gap-2 text-[14px]">
                <ShieldCheck size={16} className="shrink-0 text-status-green" />
                {event.creatorName}
              </p>
              <p className="type-data mt-0.5 truncate text-[12px] text-ink-muted">
                {event.creatorEmail} · All gates
              </p>
            </div>
            <Badge tone="green">Creator · Full access</Badge>
          </div>

          {/* Staff roster */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="type-micro text-ink-muted">Authorized scanners</span>
              <span className="type-data text-[12px] text-ink-muted">{event.staff.length} assigned</span>
            </div>

            {event.staff.length === 0 ? (
              <p className="type-body rounded-control border border-subtle bg-canvas p-4 text-[13px] text-ink-muted">
                No extra door staff added yet. Right now only your creator account can scan tickets at the gate.
              </p>
            ) : (
              <ul className="divide-y divide-subtle rounded-control border border-subtle bg-canvas">
                {event.staff.map((st) => (
                  <li key={st.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="type-section text-[14px]">{st.name}</span>
                        <Badge tone="amber">{formatGateLabel(st.gate)}</Badge>
                        <Badge tone="neutral">{st.role === "registration" ? "Registration" : "Scanner"}</Badge>
                      </div>
                      <p className="type-data mt-0.5 truncate text-[12px] text-ink-muted">{st.email}</p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => copyCode(st.id, st.accessCode)}
                        className="type-data inline-flex h-9 items-center gap-1.5 rounded-control border border-subtle bg-surface px-2.5 text-[12px] text-ink-primary hover:border-strong"
                      >
                        {copiedId === st.id ? <Check size={13} className="text-status-green" /> : <Copy size={13} />}
                        {st.accessCode}
                      </button>
                      <button
                        type="button"
                        aria-label={`Revoke access for ${st.name}`}
                        onClick={() => removeEventStaff(event.id, st.id)}
                        className="inline-flex h-9 items-center gap-1 rounded-control border border-subtle px-2.5 text-[12px] font-semibold text-status-red hover:border-status-red hover:bg-surface"
                      >
                        <Trash2 size={13} /> Revoke
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Pending / historical invitations (from backend staff workflow) */}
          {(event.invitations?.length ?? 0) > 0 && (
            <div className="flex flex-col gap-2 border-t border-subtle pt-4">
              <div className="flex items-center justify-between">
                <span className="type-micro text-ink-muted">Staff invitations</span>
                <span className="type-data text-[12px] text-ink-muted">{event.invitations?.length ?? 0} total</span>
              </div>
              <ul className="divide-y divide-subtle rounded-control border border-subtle bg-canvas">
                {event.invitations?.map((inv) => (
                  <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 p-3.5">
                    <div className="min-w-0">
                      <p className="type-data truncate text-[13px] text-ink-primary">{inv.email}</p>
                      <p className="type-micro mt-0.5 text-ink-muted">
                        {inv.role === "registration" ? "Registration" : "Scanner"} · {formatGateLabel(inv.gate)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge
                        tone={
                          inv.status === "accepted"
                            ? "green"
                            : inv.status === "revoked" || inv.status === "expired"
                              ? "red"
                              : "amber"
                        }
                      >
                        {inv.status}
                      </Badge>
                      {(inv.status === "pending" || inv.status === "sending") && (
                        <button
                          type="button"
                          onClick={() => void revokeInvitation(event.id, inv.id)}
                          className="type-micro rounded-control border border-subtle px-2.5 py-1 text-status-red hover:border-status-red hover:bg-surface"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Add staff form */}
          <form onSubmit={handleAddStaff} className="flex flex-col gap-4 border-t border-subtle pt-5">
            <h3 className="type-section text-[15px]">
              {apiOnline && event.fromApi ? "Invite door or registration staff" : "Grant scanner access"}
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="type-body text-[13px] font-medium">Staff name</span>
                <input
                  type="text"
                  value={staffName}
                  onChange={(e) => {
                    setStaffName(e.target.value);
                    setFormError(null);
                  }}
                  placeholder="Sahan Silva"
                  className="h-11 min-w-0 rounded-control border border-field bg-canvas px-3 text-[16px] text-ink-primary focus:border-strong md:h-10 md:text-[14px]"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="type-body text-[13px] font-medium">Staff email</span>
                <input
                  type="email"
                  value={staffEmail}
                  onChange={(e) => {
                    setStaffEmail(e.target.value);
                    setFormError(null);
                  }}
                  placeholder="sahan@kln.ac.lk"
                  className="h-11 min-w-0 rounded-control border border-field bg-canvas px-3 font-mono text-[16px] text-ink-primary focus:border-strong md:h-10 md:text-[14px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <span className="type-body text-[13px] font-medium">Assigned gate</span>
                <SelectMenu
                  ariaLabel="Assigned gate"
                  value={gate}
                  onChange={setGate}
                  options={GATE_OPTIONS.map((g) => ({ value: g.value, label: g.label }))}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="type-body text-[13px] font-medium">Staff role</span>
                <SelectMenu
                  ariaLabel="Staff role"
                  value={role}
                  onChange={(v) => setRole(v as StaffRole)}
                  options={[
                    { value: "scanner", label: "Gate Scanner" },
                    { value: "registration", label: "Registration Desk" },
                  ]}
                />
              </div>
            </div>

            <div className="flex justify-end">
              <Button type="submit" disabled={submitting} className="w-full sm:w-auto">
                <Plus size={16} />
                {submitting ? "Sending..." : apiOnline && event.fromApi ? "Send staff invite" : "Grant scanner access"}
              </Button>
            </div>

            {formError && <p className="type-body text-[13px] text-status-red">{formError}</p>}

            {justAdded && (
              <div className="flex flex-col gap-2 rounded-control border border-status-green bg-canvas p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="type-body font-medium text-status-green">
                    {apiOnline && event.fromApi ? `Invitation emailed to ${justAdded.email}` : `Access granted to ${justAdded.name}`}
                  </p>
                  <p className="type-data text-[12px] text-ink-secondary">
                    Staff code: <span className="text-ink-primary">{justAdded.code}</span>
                  </p>
                </div>
                <Link href="/login?role=scan&next=/scan" className="type-button text-accent-blue hover:underline">
                  Test in Door Staff login →
                </Link>
              </div>
            )}
          </form>
        </section>

        {/* Tiers & rules summary */}
        <aside className="flex flex-col gap-4 rounded-control border border-subtle bg-surface p-5 sm:p-6 lg:col-span-5 lg:self-start">
          <h2 className="type-card-title">Tiers &amp; rules</h2>
          <RulesStrip
            limit={event.rules.limit}
            limitUnit={event.rules.limitUnit}
            capPct={event.rules.capPct}
            royaltyPct={event.rules.royaltyPct}
          />
          <ul className="flex flex-col gap-2">
            {(sales?.tiers ?? event.tiers).map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 rounded-control border border-subtle bg-canvas p-3">
                <div>
                  <p className="type-section flex items-center gap-2 text-[14px]">
                    {t.name}
                    {t.studentOnly && <Badge tone="amber">Student</Badge>}
                  </p>
                  <p className="type-data mt-0.5 text-[12px] text-ink-muted">
                    {sales ? t.sold : "—"} / {t.supply} sold
                  </p>
                </div>
                <Price lkr={t.priceLkr} stacked className="items-end" />
              </li>
            ))}
          </ul>

          {apiOnline && event.fromApi && (
            <div className="flex flex-col gap-3 border-t border-subtle pt-4">
              <MicroLabel className="text-ink-muted">On-chain registration</MicroLabel>
              <p role="status" aria-live="polite" className="type-section flex items-center gap-2 text-[14px]">
                {confirmed && <Check size={16} className="shrink-0 text-status-green" />}
                {(processing || chainBusy) && <LoaderCircle size={14} className="shrink-0 animate-spin" />}
                {chainBusy && !job ? "Approve the payout wallet in your wallet app" : registrationLabel}
              </p>
              <p className="type-body text-[12px] text-ink-secondary">
                {confirmed ? "The Cardano registry is confirmed. Listing visibility is managed separately."
                  : conflict ? "Stored registration details differ from the chain or configured route. Contact the operator."
                  : job?.issue === "uncertain" ? "Checking the original submission. No replacement transaction will be sent."
                  : job?.issue === "relayer_busy" ? "Waiting for another relayer transaction to settle."
                  : job?.issue === "unavailable" ? "Registration is temporarily unavailable. Progress is saved and will be checked automatically."
                  : processing ? "You can leave this page. Registration continues in the background."
                  : legacyAttempt ? "Use the original payout wallet to resume this attempt. Any previous submission will be checked first."
                  : !cardanoConfig?.enabled ? "Cardano Preprod registration is unavailable."
                  : job || registryStatus !== "unregistered" ? "Checking the registry on Cardano Preprod."
                  : "Confirm the payout wallet with a signature. Registration locks event settings and ticket tiers."}
              </p>
              {confirmed && !cardanoReg?.local?.organizerAddressHex && (
                <p role="alert" className="type-body text-status-red">
                  The verified payout address is unavailable. Contact the operator before selling more tickets.
                </p>
              )}
              {cardanoReg?.eventId === id && cardanoReg.local && (
                <a href={cardanoReg.local.explorerUrl} target="_blank" rel="noreferrer"
                  className="type-data inline-flex items-center gap-1.5 text-[12px] text-accent-blue hover:underline">
                  View registry transaction <ExternalLink size={13} />
                </a>
              )}
              {pollFailed && <p role="alert" className="type-body text-[12px] text-status-red">Unable to refresh progress. Reconnecting…</p>}
              {chainError && !confirmed && <p role="alert" className="type-body text-[12px] text-status-red">{chainError}</p>}
              {!job && !pollFailed && (registryStatus === "unregistered" || legacyAttempt) && cardanoConfig?.enabled && (
                wallet?.isLive && !wallet.wrongNetwork ? (
                  <Button type="button" variant="outline" disabled={busy || !ownerOnline} onClick={() => void startRegistration(false)}>
                    {legacyAttempt ? "Resume registration" : "Register on-chain"}
                  </Button>
                ) : (
                  <Button type="button" variant="outline" disabled={busy || !ownerOnline} onClick={() => openWalletModal()}>
                    Connect Preprod wallet
                  </Button>
                )
              )}
              {processing && job.issue && (
                <Button type="button" variant="outline" disabled={busy || !ownerOnline} onClick={() => void startRegistration(true)}>
                  Check registration now
                </Button>
              )}
              {!confirmed && !processing && (registryStatus !== "unregistered" || pollFailed || !!job) && (
                <Button type="button" variant="outline" disabled={busy || !ownerOnline} onClick={() => setRefreshCount(n => n + 1)}>
                  Refresh chain status
                </Button>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
