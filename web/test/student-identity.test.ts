import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deriveStudentCommitmentHex,
  StudentBackupPassphraseRequiredError,
} from "../../packages/sdk/student-identity.ts";
import {
  buildEncryptedStudentBackupFile,
  buildRawCliStudentSecretFile,
  getOrCreateStudentIdentityForVerification,
  importStudentIdentity,
  markStudentIdentityBackedUp,
  parseRecoveredStudentBackupFile,
  readStudentIdentity,
  StudentIdentityMissingOnDeviceError,
  StudentIdentityOverwriteError,
} from "../src/lib/student-identity.ts";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

test("student identity survives page refreshes and OTP retries while isolating accounts", () => {
  const storage = new MemoryStorage();

  // First OTP attempt creates a deterministic local 32-byte key scoped to acct-a.
  const firstAttempt = getOrCreateStudentIdentityForVerification(storage, {
    accountId: "acct-a",
    credential: { state: "unverified" },
    universityEmail: "alice@students.example.test",
  });
  assert.match(firstAttempt.secretHex, /^[0-9a-f]{64}$/);
  assert.match(firstAttempt.commitmentHex, /^[0-9a-f]{64}$/);

  // Simulated OTP retry and full page reload reuse the exact same secret and commitment.
  const otpRetry = getOrCreateStudentIdentityForVerification(storage, {
    accountId: "acct-a",
    credential: { state: "unverified" },
    universityEmail: "alice@students.example.test",
  });
  const afterReload = readStudentIdentity(storage, "acct-a");
  assert.equal(otpRetry.secretHex, firstAttempt.secretHex);
  assert.equal(otpRetry.commitmentHex, firstAttempt.commitmentHex);
  assert.deepEqual(afterReload, firstAttempt);

  // Different account remains completely isolated.
  const accountB = getOrCreateStudentIdentityForVerification(storage, {
    accountId: "acct-b",
    credential: { state: "unverified" },
    universityEmail: "bob@students.example.test",
  });
  assert.notEqual(accountB.secretHex, firstAttempt.secretHex);
  assert.notEqual(accountB.commitmentHex, firstAttempt.commitmentHex);
  assert.equal(readStudentIdentity(storage, "acct-a")?.commitmentHex, firstAttempt.commitmentHex);
});

test("registered credentials are never silently replaced when missing or already present on device", () => {
  const emptyStorage = new MemoryStorage();

  // Registered account on backend without local key must fail closed and require backup restore.
  for (const state of ["pending_registration", "submitted", "confirmed", "retryable_failure"] as const) {
    assert.throws(
      () =>
        getOrCreateStudentIdentityForVerification(emptyStorage, {
          accountId: "acct-registered",
          credential: { state, deployment: "undeployed1:abc:def" },
        }),
      StudentIdentityMissingOnDeviceError,
    );
  }

  // Importing a different secret over an existing local identity requires explicit confirmation.
  const existing = getOrCreateStudentIdentityForVerification(emptyStorage, {
    accountId: "acct-local",
    credential: { state: "unverified" },
  });
  const differentSecret = new Uint8Array(32).fill(0x42);

  assert.throws(
    () =>
      importStudentIdentity(emptyStorage, {
        accountId: "acct-local",
        secret: differentSecret,
        credential: { state: "confirmed", deployment: "undeployed1:abc:def" },
      }),
    StudentIdentityOverwriteError,
  );

  // Same secret import is idempotent and does not raise overwrite conflict.
  const sameSecretBytes = Uint8Array.from(Buffer.from(existing.secretHex, "hex"));
  const idempotent = importStudentIdentity(emptyStorage, {
    accountId: "acct-local",
    secret: sameSecretBytes,
    credential: { state: "confirmed" },
  });
  assert.equal(idempotent.commitmentHex, existing.commitmentHex);
});

test("encrypted JSON backups and existing 32-byte CLI .secret files recover cleanly", async () => {
  const storageA = new MemoryStorage();
  const identity = getOrCreateStudentIdentityForVerification(storageA, {
    accountId: "acct-backup",
    credential: { state: "unverified" },
    universityEmail: "campus@students.example.test",
  });

  // 1. Encrypted JSON backup round-trip and tamper/passphrase checks.
  const encrypted = await buildEncryptedStudentBackupFile(identity, "portkey-passphrase-2026", "undeployed1:gen:addr");
  markStudentIdentityBackedUp(storageA, "acct-backup", "undeployed1:gen:addr");
  const encryptedBytes = new TextEncoder().encode(encrypted.json);

  await assert.rejects(
    parseRecoveredStudentBackupFile(encryptedBytes),
    StudentBackupPassphraseRequiredError,
  );
  await assert.rejects(
    parseRecoveredStudentBackupFile(encryptedBytes, "wrong-passphrase"),
    /Incorrect backup passphrase/,
  );

  const tampered = { ...encrypted.backup, commitmentHex: "0".repeat(64) };
  await assert.rejects(
    parseRecoveredStudentBackupFile(new TextEncoder().encode(JSON.stringify(tampered)), "portkey-passphrase-2026"),
    /Incorrect backup passphrase|commitment verification/,
  );

  const recoveredEncrypted = await parseRecoveredStudentBackupFile(encryptedBytes, "portkey-passphrase-2026");
  assert.equal(recoveredEncrypted.format, "encrypted-json-v1");
  assert.equal(recoveredEncrypted.commitmentHex, identity.commitmentHex);
  assert.equal(Buffer.from(recoveredEncrypted.secret).toString("hex"), identity.secretHex);

  const restoredStorage = new MemoryStorage();
  const importedFromJson = importStudentIdentity(restoredStorage, {
    accountId: "acct-backup",
    secret: recoveredEncrypted.secret,
    credential: { state: "confirmed", deployment: "undeployed1:gen:addr" },
    universityEmail: recoveredEncrypted.universityEmail,
    deployment: recoveredEncrypted.deployment,
  });
  assert.equal(importedFromJson.secretHex, identity.secretHex);
  assert.equal(importedFromJson.commitmentHex, identity.commitmentHex);

  // 2. Existing 32-byte CLI `.secret` raw file interoperability.
  const rawCliBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) rawCliBytes[i] = i + 1;
  const expectedCliCommitment = deriveStudentCommitmentHex(rawCliBytes);
  const exportedRaw = buildRawCliStudentSecretFile(identity);
  assert.equal(exportedRaw.bytes.byteLength, 32);
  assert.equal(Buffer.from(exportedRaw.bytes).toString("hex"), identity.secretHex);

  const recoveredCli = await parseRecoveredStudentBackupFile(rawCliBytes);
  assert.equal(recoveredCli.format, "cli-raw-32");
  assert.equal(recoveredCli.commitmentHex, expectedCliCommitment);

  const cliStorage = new MemoryStorage();
  const importedCli = importStudentIdentity(cliStorage, {
    accountId: "acct-cli",
    secret: recoveredCli.secret,
    credential: { state: "confirmed" },
  });
  assert.equal(importedCli.commitmentHex, expectedCliCommitment);
});
