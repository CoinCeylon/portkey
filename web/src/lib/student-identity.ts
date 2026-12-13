import {
  bytesToLowerHex,
  deriveStudentCommitmentHex,
  encryptStudentCredentialBackup,
  exportRawStudentSecretBytes,
  generateStudentSecret,
  lowerHexToBytes,
  recoverStudentCredentialSecret,
  type EncryptedStudentBackupV1,
  type RecoveredStudentCredential,
} from "../../../packages/sdk/student-identity.ts";
import type { StudentCredentialStatus } from "./api.ts";

const IDENTITY_KEY_PREFIX = "portkey:student-identity:v1:";
const hex32Pattern = /^[0-9a-f]{64}$/;

export type IdentityStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export type StoredStudentIdentityV1 = {
  version: 1;
  accountId: string;
  secretHex: string;
  commitmentHex: string;
  createdAt: string;
  universityEmail?: string;
  deployment?: string;
  backedUpAt?: string;
};

export class StudentIdentityMissingOnDeviceError extends Error {
  constructor(
    message = "Your student status is already registered, but the private student key is missing from this browser. Restore your credential backup to continue.",
  ) {
    super(message);
    this.name = "StudentIdentityMissingOnDeviceError";
  }
}

export class StudentIdentityOverwriteError extends Error {
  readonly existingCommitmentHex: string;
  readonly incomingCommitmentHex: string;

  constructor(existingCommitmentHex: string, incomingCommitmentHex: string, registeredOnServer: boolean) {
    super(
      registeredOnServer
        ? "This account already has a different student credential registered on Midnight. Replacing the local key will only work with the original backup matching your registered commitment."
        : "This browser already holds a generated student key for this account. Confirm replacement only if you want to import another backup.",
    );
    this.name = "StudentIdentityOverwriteError";
    this.existingCommitmentHex = existingCommitmentHex;
    this.incomingCommitmentHex = incomingCommitmentHex;
  }
}

function identityStorageKey(accountId: string): string {
  const clean = accountId.trim();
  if (!clean) throw new Error("Sign in to access your student credential identity.");
  return `${IDENTITY_KEY_PREFIX}${clean}`;
}

export function hasRegisteredServerCredential(credential: StudentCredentialStatus | null | undefined): boolean {
  return Boolean(credential && credential.state !== "unverified");
}

function validateStoredRecord(raw: unknown, expectedAccountId: string): StoredStudentIdentityV1 {
  const record = raw as Partial<StoredStudentIdentityV1> | null;
  if (
    !record ||
    record.version !== 1 ||
    record.accountId !== expectedAccountId ||
    typeof record.secretHex !== "string" ||
    !hex32Pattern.test(record.secretHex) ||
    typeof record.commitmentHex !== "string" ||
    !hex32Pattern.test(record.commitmentHex) ||
    typeof record.createdAt !== "string"
  ) {
    throw new Error("Saved student credential on this device is corrupted. Restore your credential backup.");
  }

  const secret = lowerHexToBytes(record.secretHex, 32, "Saved student credential");
  let derived: string;
  try {
    derived = deriveStudentCommitmentHex(secret);
  } finally {
    secret.fill(0);
  }
  if (derived !== record.commitmentHex) {
    throw new Error("Saved student credential commitment mismatch. Restore your credential backup.");
  }

  return {
    version: 1,
    accountId: expectedAccountId,
    secretHex: record.secretHex,
    commitmentHex: record.commitmentHex,
    createdAt: record.createdAt,
    ...(typeof record.universityEmail === "string" && record.universityEmail ? { universityEmail: record.universityEmail } : {}),
    ...(typeof record.deployment === "string" && record.deployment ? { deployment: record.deployment } : {}),
    ...(typeof record.backedUpAt === "string" && record.backedUpAt ? { backedUpAt: record.backedUpAt } : {}),
  };
}

export function readStudentIdentity(
  storage: Pick<Storage, "getItem">,
  accountId: string,
): StoredStudentIdentityV1 | null {
  const clean = accountId.trim();
  if (!clean) return null;
  const raw = storage.getItem(identityStorageKey(clean));
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Saved student credential on this device is unreadable. Restore your credential backup.");
  }
  return validateStoredRecord(parsed, clean);
}

function writeStudentIdentity(storage: Pick<Storage, "setItem">, record: StoredStudentIdentityV1): StoredStudentIdentityV1 {
  storage.setItem(identityStorageKey(record.accountId), JSON.stringify(record));
  return record;
}

export function getOrCreateStudentIdentityForVerification(
  storage: Pick<Storage, "getItem" | "setItem">,
  input: {
    accountId: string;
    credential: StudentCredentialStatus | null;
    universityEmail?: string;
    randomBytesFn?: (length: number) => Uint8Array;
  },
): StoredStudentIdentityV1 {
  const cleanAccountId = input.accountId.trim();
  const existing = readStudentIdentity(storage, cleanAccountId);
  const cleanEmail = input.universityEmail?.trim().toLowerCase();
  const deployment = input.credential?.deployment;

  if (existing) {
    const next: StoredStudentIdentityV1 = {
      ...existing,
      ...(cleanEmail && !existing.universityEmail ? { universityEmail: cleanEmail } : {}),
      ...(deployment && !existing.deployment ? { deployment } : {}),
    };
    if (next.universityEmail !== existing.universityEmail || next.deployment !== existing.deployment) {
      return writeStudentIdentity(storage, next);
    }
    return existing;
  }

  if (hasRegisteredServerCredential(input.credential)) {
    throw new StudentIdentityMissingOnDeviceError();
  }

  const secret = generateStudentSecret(input.randomBytesFn);
  try {
    const commitmentHex = deriveStudentCommitmentHex(secret);
    // Guard against concurrent creation across tabs on the same account.
    const concurrent = readStudentIdentity(storage, cleanAccountId);
    if (concurrent) return concurrent;

    const record: StoredStudentIdentityV1 = {
      version: 1,
      accountId: cleanAccountId,
      secretHex: bytesToLowerHex(secret),
      commitmentHex,
      createdAt: new Date().toISOString(),
      ...(cleanEmail ? { universityEmail: cleanEmail } : {}),
    };
    return writeStudentIdentity(storage, record);
  } finally {
    secret.fill(0);
  }
}

export function importStudentIdentity(
  storage: Pick<Storage, "getItem" | "setItem">,
  input: {
    accountId: string;
    secret: Uint8Array;
    universityEmail?: string;
    deployment?: string;
    credential: StudentCredentialStatus | null;
    allowReplaceExisting?: boolean;
  },
): StoredStudentIdentityV1 {
  const cleanAccountId = input.accountId.trim();
  const commitmentHex = deriveStudentCommitmentHex(input.secret);
  const existing = readStudentIdentity(storage, cleanAccountId);
  const cleanEmail = input.universityEmail?.trim().toLowerCase();
  const deployment = input.deployment ?? input.credential?.deployment;

  if (existing && existing.commitmentHex === commitmentHex) {
    const merged: StoredStudentIdentityV1 = {
      ...existing,
      ...(cleanEmail && !existing.universityEmail ? { universityEmail: cleanEmail } : {}),
      ...(deployment && !existing.deployment ? { deployment } : {}),
    };
    return writeStudentIdentity(storage, merged);
  }

  if (existing && !input.allowReplaceExisting) {
    throw new StudentIdentityOverwriteError(
      existing.commitmentHex,
      commitmentHex,
      hasRegisteredServerCredential(input.credential),
    );
  }

  const record: StoredStudentIdentityV1 = {
    version: 1,
    accountId: cleanAccountId,
    secretHex: bytesToLowerHex(input.secret),
    commitmentHex,
    createdAt: new Date().toISOString(),
    backedUpAt: new Date().toISOString(),
    ...(cleanEmail ? { universityEmail: cleanEmail } : {}),
    ...(deployment ? { deployment } : {}),
  };
  return writeStudentIdentity(storage, record);
}

export function markStudentIdentityBackedUp(
  storage: Pick<Storage, "getItem" | "setItem">,
  accountId: string,
  deployment?: string,
): StoredStudentIdentityV1 {
  const existing = readStudentIdentity(storage, accountId);
  if (!existing) throw new StudentIdentityMissingOnDeviceError();
  return writeStudentIdentity(storage, {
    ...existing,
    backedUpAt: new Date().toISOString(),
    ...(deployment ? { deployment } : {}),
  });
}

export async function buildEncryptedStudentBackupFile(
  identity: StoredStudentIdentityV1,
  passphrase: string,
  deployment?: string,
): Promise<{ backup: EncryptedStudentBackupV1; json: string; filename: string }> {
  const secret = lowerHexToBytes(identity.secretHex, 32, "Student credential secret");
  try {
    const backup = await encryptStudentCredentialBackup(secret, passphrase, {
      universityEmail: identity.universityEmail,
      deployment: deployment ?? identity.deployment,
    });
    return {
      backup,
      json: `${JSON.stringify(backup, null, 2)}\n`,
      filename: `portkey-student-backup-${identity.commitmentHex.slice(0, 8)}.json`,
    };
  } finally {
    secret.fill(0);
  }
}

export function buildRawCliStudentSecretFile(identity: StoredStudentIdentityV1): {
  bytes: Uint8Array;
  filename: string;
} {
  const secret = lowerHexToBytes(identity.secretHex, 32, "Student credential secret");
  try {
    return {
      bytes: exportRawStudentSecretBytes(secret),
      filename: `student-${identity.commitmentHex.slice(0, 8)}.secret`,
    };
  } finally {
    secret.fill(0);
  }
}

export async function parseRecoveredStudentBackupFile(
  fileBytes: Uint8Array,
  passphrase?: string,
): Promise<RecoveredStudentCredential> {
  return recoverStudentCredentialSecret(fileBytes, passphrase);
}

export function downloadBrowserFile(filename: string, data: Uint8Array | string, mimeType: string): void {
  const blobPart: BlobPart = typeof data === "string" ? data : new Uint8Array(data);
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}
