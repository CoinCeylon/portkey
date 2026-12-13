"use client";

import {
  CheckCircle2,
  Download,
  KeyRound,
  LoaderCircle,
  ShieldCheck,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { StudentBackupPassphraseRequiredError } from "../../../packages/sdk/student-identity.ts";
import {
  requestStudentVerificationApi,
  retryStudentCredentialApi,
  verifyStudentOtpApi,
  type StudentCredentialStatus,
} from "@/lib/api";
import { waitForStudentCredential } from "@/lib/cardano/student-purchase";
import { useStore } from "@/lib/store";
import {
  buildEncryptedStudentBackupFile,
  buildRawCliStudentSecretFile,
  downloadBrowserFile,
  getOrCreateStudentIdentityForVerification,
  importStudentIdentity,
  markStudentIdentityBackedUp,
  parseRecoveredStudentBackupFile,
  readStudentIdentity,
  StudentIdentityMissingOnDeviceError,
  StudentIdentityOverwriteError,
  type StoredStudentIdentityV1,
} from "@/lib/student-identity";
import { Button, cx } from "./ui";

const fieldClass =
  "h-11 min-w-0 rounded-control border border-field bg-canvas px-3 text-ink-primary focus:border-strong md:h-10";

const issuanceMessages: Record<Exclude<StudentCredentialStatus["state"], "unverified" | "confirmed">, string> = {
  pending_registration: "Issuing student credential on Midnight. Keep this window open or check back shortly.",
  submitted: "Issuing student credential. Waiting for canonical Midnight finality.",
  retryable_failure: "Issuance paused on chain confirmation. Retry with the same local credential.",
  terminal_failure: "Midnight could not issue this credential. Contact the event organiser.",
};

function readLocalIdentitySafe(accountId: string | null): {
  identity: StoredStudentIdentityV1 | null;
  readError: string | null;
} {
  if (!accountId || typeof window === "undefined") {
    return { identity: null, readError: null };
  }
  try {
    return { identity: readStudentIdentity(window.localStorage, accountId), readError: null };
  } catch (err) {
    return {
      identity: null,
      readError: err instanceof Error ? err.message : "Could not read local student credential.",
    };
  }
}

export function VerifyDrawer() {
  const { verifyOpen, session, backendAccountId } = useStore();
  return verifyOpen ? (
    <VerificationForm key={`${session?.id ?? "anon"}:${backendAccountId ?? "none"}`} initialEmail={session?.email ?? ""} />
  ) : null;
}

function VerificationForm({ initialEmail }: { initialEmail: string }) {
  const {
    closeVerify,
    verified,
    studentAccountAvailable,
    backendAccountId,
    studentCredential,
    refreshStudentCredential,
  } = useStore();

  const [step, setStep] = useState<"email" | "otp" | "issuance">("email");
  const [email, setEmail] = useState(initialEmail);
  const [otp, setOtp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [issuance, setIssuance] = useState<StudentCredentialStatus | null>(null);

  const [localIdentity, setLocalIdentity] = useState<StoredStudentIdentityV1 | null>(() =>
    readLocalIdentitySafe(backendAccountId).identity,
  );
  const [identityError, setIdentityError] = useState<string | null>(() =>
    readLocalIdentitySafe(backendAccountId).readError,
  );

  // Backup state
  const [backupOpen, setBackupOpen] = useState(false);
  const [backupPassphrase, setBackupPassphrase] = useState("");
  const [backupNotice, setBackupNotice] = useState<string | null>(null);

  // Restore / CLI recovery state
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreBytes, setRestoreBytes] = useState<Uint8Array | null>(null);
  const [restoreFilename, setRestoreFilename] = useState<string | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [needsRestorePassphrase, setNeedsRestorePassphrase] = useState(false);
  const [overwritePrompt, setOverwritePrompt] = useState<StudentIdentityOverwriteError | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);

  const lifecycle = useRef<AbortController | null>(null);
  const effectiveStep = studentCredential && studentCredential.state !== "unverified" ? "issuance" : step;
  const effectiveCredential = effectiveStep === "issuance" ? (issuance ?? studentCredential) : studentCredential;

  const syncLocalIdentity = useCallback(() => {
    const { identity, readError } = readLocalIdentitySafe(backendAccountId);
    setLocalIdentity(identity);
    setIdentityError(readError);
    return identity;
  }, [backendAccountId]);

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    void refreshStudentCredential(controller.signal);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeVerify();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      controller.abort();
      window.removeEventListener("keydown", onKey);
    };
  }, [closeVerify, refreshStudentCredential]);

  // If the server already shows a pending or submitted credential on open/refresh, continue polling automatically.
  useEffect(() => {
    if (!studentCredential || (studentCredential.state !== "pending_registration" && studentCredential.state !== "submitted")) {
      return;
    }
    const signal = lifecycle.current?.signal;
    void waitForStudentCredential(studentCredential, () => refreshStudentCredential(signal)).then((latest) => {
      if (!signal?.aborted && latest) setIssuance(latest);
    });
  }, [studentCredential, refreshStudentCredential]);

  const resolveIdentityForVerification = () => {
    if (!backendAccountId) {
      throw new Error("Sign in to verify your student status.");
    }
    const createdOrExisting = getOrCreateStudentIdentityForVerification(window.localStorage, {
      accountId: backendAccountId,
      credential: effectiveCredential,
      universityEmail: email,
    });
    setLocalIdentity(createdOrExisting);
    setIdentityError(null);
    return createdOrExisting;
  };

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!studentAccountAvailable || waiting) return;
    setWaiting(true);
    setError(null);
    setRestoreNotice(null);
    try {
      const identity = resolveIdentityForVerification();
      await requestStudentVerificationApi(email.trim().toLowerCase(), identity.commitmentHex);
      setStep("otp");
    } catch (err) {
      if (err instanceof StudentIdentityMissingOnDeviceError) {
        setRestoreOpen(true);
      }
      setError(err instanceof Error ? err.message : "Could not send a verification code.");
    } finally {
      setWaiting(false);
    }
  };

  const followIssuance = async (initial: StudentCredentialStatus) => {
    const signal = lifecycle.current?.signal;
    setIssuance(initial);
    setStep("issuance");
    const result =
      initial.state === "confirmed"
        ? await refreshStudentCredential(signal)
        : await waitForStudentCredential(initial, () => refreshStudentCredential(signal));
    if (!signal?.aborted) {
      setIssuance(result);
      syncLocalIdentity();
    }
  };

  const verifyCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!studentAccountAvailable || waiting || !/^\d{6}$/.test(otp)) return;
    setWaiting(true);
    setError(null);
    try {
      const identity = resolveIdentityForVerification();
      const initial = await verifyStudentOtpApi(email.trim().toLowerCase(), identity.commitmentHex, otp);
      await followIssuance(initial);
    } catch (err) {
      if (err instanceof StudentIdentityMissingOnDeviceError) {
        setRestoreOpen(true);
      }
      setError(err instanceof Error ? err.message : "The student code could not be verified.");
    } finally {
      setWaiting(false);
    }
  };

  const refresh = async (retry: boolean) => {
    setWaiting(true);
    setError(null);
    try {
      if (retry) {
        await followIssuance(await retryStudentCredentialApi());
      } else {
        const status = await refreshStudentCredential(lifecycle.current?.signal);
        setIssuance(status);
        setStep(status?.state === "unverified" ? "email" : "issuance");
        syncLocalIdentity();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh credential status.");
    } finally {
      setWaiting(false);
    }
  };

  const handleEncryptedBackup = async (event: FormEvent) => {
    event.preventDefault();
    if (!backendAccountId || !localIdentity) return;
    setError(null);
    setBackupNotice(null);
    try {
      const file = await buildEncryptedStudentBackupFile(
        localIdentity,
        backupPassphrase,
        effectiveCredential?.deployment,
      );
      downloadBrowserFile(file.filename, file.json, "application/json");
      const updated = markStudentIdentityBackedUp(
        window.localStorage,
        backendAccountId,
        effectiveCredential?.deployment,
      );
      setLocalIdentity(updated);
      setBackupPassphrase("");
      setBackupOpen(false);
      setBackupNotice(`Encrypted backup saved as ${file.filename}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export encrypted student backup.");
    }
  };

  const handleRawCliBackup = () => {
    if (!backendAccountId || !localIdentity) return;
    setError(null);
    setBackupNotice(null);
    try {
      const file = buildRawCliStudentSecretFile(localIdentity);
      downloadBrowserFile(file.filename, file.bytes, "application/octet-stream");
      const updated = markStudentIdentityBackedUp(
        window.localStorage,
        backendAccountId,
        effectiveCredential?.deployment,
      );
      setLocalIdentity(updated);
      setBackupNotice(`CLI-compatible 32-byte key saved as ${file.filename}. Keep this file private.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export CLI student key.");
    }
  };

  const handleRestoreFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    setError(null);
    setRestoreNotice(null);
    setOverwritePrompt(null);
    setConfirmOverwrite(false);
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    setRestoreBytes(bytes);
    setRestoreFilename(file.name);
    setNeedsRestorePassphrase(false);
    await attemptRestore(bytes, restorePassphrase, false);
  };

  const attemptRestore = async (bytes: Uint8Array, passphrase: string, allowReplace: boolean) => {
    if (!backendAccountId) return;
    setError(null);
    setRestoreNotice(null);
    try {
      const recovered = await parseRecoveredStudentBackupFile(bytes, passphrase || undefined);
      try {
        const imported = importStudentIdentity(window.localStorage, {
          accountId: backendAccountId,
          secret: recovered.secret,
          universityEmail: recovered.universityEmail ?? (email.trim() || undefined),
          deployment: recovered.deployment,
          credential: effectiveCredential,
          allowReplaceExisting: allowReplace,
        });
        setLocalIdentity(imported);
        setIdentityError(null);
        setRestoreBytes(null);
        setRestoreFilename(null);
        setRestorePassphrase("");
        setNeedsRestorePassphrase(false);
        setOverwritePrompt(null);
        setConfirmOverwrite(false);
        setRestoreOpen(false);
        if (recovered.universityEmail && !email) {
          setEmail(recovered.universityEmail);
        }
        setRestoreNotice(
          recovered.format === "cli-raw-32"
            ? `Imported 32-byte CLI credential (${imported.commitmentHex.slice(0, 12)}…).`
            : `Restored encrypted credential (${imported.commitmentHex.slice(0, 12)}…).`,
        );
      } finally {
        recovered.secret.fill(0);
      }
    } catch (err) {
      if (err instanceof StudentBackupPassphraseRequiredError) {
        setNeedsRestorePassphrase(true);
        return;
      }
      if (err instanceof StudentIdentityOverwriteError) {
        setOverwritePrompt(err);
        return;
      }
      setError(err instanceof Error ? err.message : "Could not restore student credential file.");
    }
  };

  const submitRestoreForm = async (event: FormEvent) => {
    event.preventDefault();
    if (!restoreBytes) return;
    await attemptRestore(restoreBytes, restorePassphrase, confirmOverwrite);
  };

  const status = effectiveCredential?.state;
  const statusMessage = status && status !== "confirmed" && status !== "unverified" ? issuanceMessages[status] : null;
  const canEnterEmail = studentAccountAvailable && studentCredential?.state === "unverified" && effectiveStep === "email";
  const showOtp = studentAccountAvailable && effectiveStep === "otp";
  const missingLocalKeyForRegistered =
    Boolean(studentAccountAvailable && effectiveCredential && effectiveCredential.state !== "unverified" && !localIdentity);

  const activeProgressLabel = !studentAccountAvailable
    ? "Sign in with your account first"
    : missingLocalKeyForRegistered
      ? "Restore your student credential backup"
      : verified && localIdentity
        ? "Student status verified"
        : status === "pending_registration" || status === "submitted"
          ? "Issuing student credential"
          : effectiveStep === "otp" || waiting
            ? "Verifying university email"
            : "Verifying university email";

  const progressStageIndex =
    verified && localIdentity ? 3 : status === "pending_registration" || status === "submitted" ? 2 : 1;

  const formError = (error ?? identityError) && (
    <p role="alert" className="type-body flex items-start gap-2 rounded-control border border-status-red bg-canvas p-3 text-[13px] text-status-red">
      <TriangleAlert size={15} className="mt-0.5 shrink-0" />
      <span>{error ?? identityError}</span>
    </p>
  );

  const restorePanel = (
    <form onSubmit={submitRestoreForm} className="flex flex-col gap-3 rounded-control border border-subtle bg-canvas p-3.5">
      <div className="flex items-center justify-between gap-2">
        <p className="type-section flex items-center gap-2 text-[14px]">
          <Upload size={15} className="text-accent-blue" /> Restore credential backup
        </p>
        {!missingLocalKeyForRegistered && (
          <button
            type="button"
            onClick={() => {
              setRestoreOpen(false);
              setRestoreBytes(null);
              setOverwritePrompt(null);
            }}
            className="type-micro text-ink-secondary hover:text-ink-primary"
          >
            Hide
          </button>
        )}
      </div>
      <p className="type-body text-[13px] text-ink-secondary">
        Import a Portkey encrypted JSON backup or an existing 32-byte CLI <code className="font-mono">.secret</code> file. Secrets stay on this device.
      </p>
      <label className="type-body flex cursor-pointer items-center justify-center gap-2 rounded-control border border-field bg-surface px-3 py-2 text-[13px] font-medium hover:border-strong">
        <Upload size={14} />
        <span>{restoreFilename ?? "Choose backup or .secret file"}</span>
        <input
          type="file"
          accept=".json,.secret,.txt,*/*"
          className="sr-only"
          onChange={(event) => void handleRestoreFileChange(event)}
        />
      </label>
      {needsRestorePassphrase && (
        <label className="flex flex-col gap-1.5">
          <span className="type-body text-[13px] font-medium">Backup passphrase</span>
          <input
            type="password"
            required
            value={restorePassphrase}
            onChange={(event) => setRestorePassphrase(event.target.value)}
            className={fieldClass}
            autoComplete="off"
          />
        </label>
      )}
      {overwritePrompt && (
        <div className="flex flex-col gap-2 rounded-control border border-subtle bg-surface p-3 text-[12px]">
          <p className="type-body text-ink-primary">{overwritePrompt.message}</p>
          <p className="font-mono text-ink-secondary">
            Current: {overwritePrompt.existingCommitmentHex.slice(0, 14)}… · Backup: {overwritePrompt.incomingCommitmentHex.slice(0, 14)}…
          </p>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={confirmOverwrite}
              onChange={(event) => setConfirmOverwrite(event.target.checked)}
            />
            <span>Replace the local student key for this account</span>
          </label>
        </div>
      )}
      {restoreBytes && (needsRestorePassphrase || overwritePrompt) && (
        <Button type="submit" disabled={Boolean(overwritePrompt && !confirmOverwrite)}>
          Unlock and restore credential
        </Button>
      )}
    </form>
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-scrim" onClick={closeVerify}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Verify university status"
        onClick={(event) => event.stopPropagation()}
        className={cx(
          "flex h-full w-full max-w-[420px] flex-col overflow-y-auto border-l border-strong bg-surface p-5 text-ink-primary [overflow-wrap:anywhere] md:p-6",
        )}
      >
        <div className="flex items-center justify-between border-b border-subtle pb-4">
          <h2 className="type-card-title">Verify university status</h2>
          <button
            onClick={closeVerify}
            aria-label="Close"
            className="flex h-10 w-10 items-center justify-center rounded-control text-ink-secondary hover:bg-elevated hover:text-ink-primary"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-5 flex flex-1 flex-col gap-5">
          {studentAccountAvailable && (
            <div className="rounded-control border border-subtle bg-canvas p-3.5">
              <div className="flex items-center justify-between gap-2">
                <p role="status" className="type-body flex items-center gap-2 text-[13px] font-medium text-ink-primary">
                  {(waiting || status === "pending_registration" || status === "submitted") && (
                    <LoaderCircle size={14} className="animate-spin text-accent-blue" />
                  )}
                  {verified && localIdentity && <CheckCircle2 size={15} className="text-status-green" />}
                  <span>{activeProgressLabel}</span>
                </p>
                <span className="font-mono text-[11px] text-ink-secondary">{progressStageIndex}/3</span>
              </div>
              <ol className="mt-2.5 grid grid-cols-3 gap-1.5 text-[11px]">
                <li
                  className={cx(
                    "border-t-2 pt-1.5",
                    progressStageIndex >= 1 ? "border-accent-blue text-ink-primary" : "border-subtle text-ink-secondary",
                  )}
                >
                  1. Verify email
                </li>
                <li
                  className={cx(
                    "border-t-2 pt-1.5",
                    progressStageIndex >= 2 ? "border-accent-blue text-ink-primary" : "border-subtle text-ink-secondary",
                  )}
                >
                  2. Issue key
                </li>
                <li
                  className={cx(
                    "border-t-2 pt-1.5",
                    progressStageIndex >= 3 ? "border-status-green text-ink-primary" : "border-subtle text-ink-secondary",
                  )}
                >
                  3. Verified
                </li>
              </ol>
            </div>
          )}

          {restoreNotice && (
            <p role="status" className="type-body rounded-control border border-status-green bg-canvas p-3 text-[13px] text-status-green">
              {restoreNotice}
            </p>
          )}
          {backupNotice && (
            <p role="status" className="type-body rounded-control border border-status-green bg-canvas p-3 text-[13px] text-status-green">
              {backupNotice}
            </p>
          )}

          {verified && localIdentity ? (
            <>
              <div className="flex items-start gap-3 rounded-control border border-status-green bg-canvas p-4">
                <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-status-green" />
                <div>
                  <p className="type-section">Student status verified</p>
                  <p className="type-body mt-1 text-ink-secondary">
                    Your private student pass is saved on this device and binds automatically when you purchase student tickets.
                  </p>
                  <p className="mt-2 font-mono text-[11px] text-ink-secondary">
                    Commitment {localIdentity.commitmentHex.slice(0, 12)}…{localIdentity.commitmentHex.slice(-8)}
                  </p>
                </div>
              </div>

              <div className="flex flex-col gap-3 rounded-control border border-subtle bg-canvas p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="type-section flex items-center gap-2 text-[14px]">
                      <KeyRound size={15} className="text-accent-blue" /> Back up your student key
                    </p>
                    <p className="type-body mt-1 text-[13px] text-ink-secondary">
                      {localIdentity.backedUpAt
                        ? `Last backed up ${new Date(localIdentity.backedUpAt).toLocaleDateString()}.`
                        : "Save an encrypted backup so you can recover this pass in another browser."}
                    </p>
                  </div>
                  {!backupOpen && (
                    <Button variant="outline" onClick={() => setBackupOpen(true)}>
                      <Download size={14} /> Back up
                    </Button>
                  )}
                </div>

                {backupOpen && (
                  <form onSubmit={handleEncryptedBackup} className="flex flex-col gap-3 border-t border-subtle pt-3">
                    <label className="flex flex-col gap-1.5">
                      <span className="type-body text-[13px] font-medium">Encryption passphrase (min 8 chars)</span>
                      <input
                        type="password"
                        minLength={8}
                        required
                        value={backupPassphrase}
                        onChange={(event) => setBackupPassphrase(event.target.value)}
                        className={fieldClass}
                        autoComplete="new-password"
                      />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit">
                        <Download size={14} /> Download encrypted backup
                      </Button>
                      <Button type="button" variant="outline" onClick={() => setBackupOpen(false)}>
                        Cancel
                      </Button>
                    </div>
                    <button
                      type="button"
                      onClick={handleRawCliBackup}
                      className="type-micro text-left text-ink-secondary underline hover:text-ink-primary"
                    >
                      Export raw 32-byte CLI .secret file instead
                    </button>
                  </form>
                )}
              </div>

              {formError}
              <Button block onClick={closeVerify}>Continue</Button>
            </>
          ) : missingLocalKeyForRegistered ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-start gap-3 rounded-control border border-status-red bg-canvas p-4">
                <TriangleAlert size={20} className="mt-0.5 shrink-0 text-status-red" />
                <div>
                  <p className="type-section">Student key missing on this browser</p>
                  <p className="type-body mt-1 text-[13px] text-ink-secondary">
                    This account already holds a {effectiveCredential?.state === "confirmed" ? "confirmed" : "registered"} student credential. Restore your backup file rather than creating a replacement key.
                  </p>
                </div>
              </div>
              {restorePanel}
              {formError}
              <Button variant="outline" disabled={waiting} onClick={() => void refresh(false)}>
                {waiting && <LoaderCircle size={15} className="animate-spin" />} Refresh status
              </Button>
            </div>
          ) : canEnterEmail ? (
            <form onSubmit={sendCode} className="flex flex-col gap-4">
              <div className="flex items-start gap-3 rounded-control border border-subtle bg-canvas p-4">
                <ShieldCheck size={20} className="mt-0.5 shrink-0 text-accent-blue" />
                <div className="flex flex-col gap-1">
                  <p className="type-body text-ink-secondary">
                    Enter your university email. Your private 32-byte student pass is generated automatically on this device and never leaves it.
                  </p>
                  {localIdentity && (
                    <p className="font-mono text-[11px] text-ink-secondary">
                      Local key ready ({localIdentity.commitmentHex.slice(0, 12)}…)
                    </p>
                  )}
                </div>
              </div>
              <label className="flex flex-col gap-2">
                <span className="type-body font-medium">University email</span>
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className={fieldClass}
                  autoComplete="email"
                />
              </label>
              {formError}
              <Button type="submit" block disabled={waiting}>
                {waiting && <LoaderCircle size={15} className="animate-spin" />} Send verification code
              </Button>
              {!restoreOpen ? (
                <button
                  type="button"
                  onClick={() => setRestoreOpen(true)}
                  className="type-micro text-left text-ink-secondary underline hover:text-ink-primary"
                >
                  Restore an existing student backup or CLI .secret file
                </button>
              ) : (
                restorePanel
              )}
            </form>
          ) : showOtp ? (
            <form onSubmit={verifyCode} className="flex flex-col gap-4">
              <p className="type-body text-ink-secondary">Enter the 6-digit code sent to {email}.</p>
              <label className="flex flex-col gap-2">
                <span className="type-body font-medium">6-digit code</span>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otp}
                  onChange={(event) => setOtp(event.target.value.replace(/\D/g, ""))}
                  className={fieldClass + " font-mono tracking-[0.2em]"}
                  autoComplete="one-time-code"
                />
              </label>
              {formError}
              <div className="flex gap-2">
                <Button type="button" variant="outline" disabled={waiting} onClick={() => setStep("email")}>
                  Back
                </Button>
                <Button type="submit" className="flex-1" disabled={waiting || otp.length !== 6}>
                  {waiting && <LoaderCircle size={15} className="animate-spin" />} Verify
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col gap-4">
              <p role="status" className="type-body text-ink-secondary">
                {!studentAccountAvailable
                  ? "Sign in to the live backend to verify your student credential."
                  : statusMessage ?? "Checking student credential status."}
              </p>
              {localIdentity && studentAccountAvailable && status !== "unverified" && (
                <p className="font-mono text-[11px] text-ink-secondary">
                  Local pass commitment {localIdentity.commitmentHex.slice(0, 12)}…
                </p>
              )}
              {formError}
              {studentAccountAvailable && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" disabled={waiting} onClick={() => void refresh(false)}>
                    {waiting && <LoaderCircle size={15} className="animate-spin" />} Refresh status
                  </Button>
                  {status === "retryable_failure" && (
                    <Button disabled={waiting} onClick={() => void refresh(true)}>
                      Retry issuance
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
