import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLiveMidnightStudentProver } from '../../../contracts/midnight/src/student-companion.ts';
import { startStudentCompanionServer } from '../../../contracts/midnight/src/student-companion-http.ts';
import { desktopApproval } from './student-approval.ts';

function loadOrCreatePairingToken(): string {
  const fromEnv = process.env.PORTKEY_STUDENT_COMPANION_TOKEN?.trim();
  if (fromEnv) {
    if (fromEnv.length < 32) {
      throw new Error('PORTKEY_STUDENT_COMPANION_TOKEN must be at least 32 characters.');
    }
    return fromEnv;
  }

  const tokenFile = process.env.PORTKEY_STUDENT_COMPANION_TOKEN_FILE?.trim() ||
    join(homedir(), '.portkey', 'student-companion.token');
  if (existsSync(tokenFile)) {
    const existing = readFileSync(tokenFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(existing)) {
      return existing;
    }
    throw new Error('Existing student companion token file is invalid. Restore the original file.');
  }

  const token = randomBytes(32).toString('hex');
  mkdirSync(dirname(tokenFile), { recursive: true, mode: 0o700 });
  writeFileSync(tokenFile, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  try {
    chmodSync(tokenFile, 0o600);
  } catch {
    // Non-POSIX filesystems ignore chmod bits.
  }
  return token;
}

async function main() {
  const port = Number(process.env.PORTKEY_STUDENT_COMPANION_PORT ?? 16301);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORTKEY_STUDENT_COMPANION_PORT must be a valid TCP port.');
  }

  const allowedOrigins = (process.env.PORTKEY_STUDENT_COMPANION_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const pairingToken = loadOrCreatePairingToken();
  const prover = createLiveMidnightStudentProver();
  const approvePairing = desktopApproval();
  const server = await startStudentCompanionServer({
    host: '127.0.0.1',
    port,
    pairingToken,
    approvePairing,
    allowedOrigins,
    prover,
  });

  console.log('Portkey Local Student Companion listening (loopback only).');
  console.log(`  URL: ${server.url}`);
  console.log(`  Proof server: ${prover.proofServerUrl}`);
  console.log(`  Allowed origins: ${allowedOrigins.join(', ')}`);
  console.log(`  Midnight fee wallet configured: ${prover.configured ? 'yes' : 'no (set PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED)'}`);
  console.log(`  Device approval: ${approvePairing ? 'enabled' : 'unavailable (requires a local desktop and Zenity)'}`);

  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Student companion startup failed.');
  process.exitCode = 1;
});
