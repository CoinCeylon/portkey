import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { connectSmtp } from './mail.ts';
import { createStudentIssuance, type StudentIssuer } from './student-issuance.ts';

type Issuer = StudentIssuer & { close(): Promise<void> };
type MidnightModule = { openMidnightIssuer(address: string, secret: Uint8Array): Promise<Issuer> };

async function start() {
  const config = loadConfig(process.env);
  const mailer = await connectSmtp(config.smtp);
  process.umask(0o077);
  if (config.databasePath !== ':memory:') mkdirSync(dirname(config.databasePath), { recursive: true, mode: 0o700 });
  const db = openDatabase(config.databasePath);
  let issuer: Issuer | undefined;
  let stopWorker: (() => Promise<void>) | undefined;

  async function close() {
    try {
      await stopWorker?.();
      await issuer?.close();
    } finally {
      db.close();
    }
  }

  try {
    if (config.student) {
      // Keep the ordinary backend independent of generated Compact artifacts when B4 is disabled.
      const moduleUrl = new URL('../../../contracts/midnight/src/backend-issuer.ts', import.meta.url);
      const { openMidnightIssuer }: MidnightModule = await import(moduleUrl.href);
      try {
        issuer = await openMidnightIssuer(config.student.address, config.student.issuerSecret);
      } finally {
        config.student.issuerSecret.fill(0);
      }
    }
    const studentEligibility = config.student && issuer && {
      domains: config.student.domains, emailKey: config.student.emailKey, deployment: issuer.deployment,
    };
    const app = createApp({ ...config, db, mailer, studentEligibility });
    if (issuer) {
      stopWorker = createStudentIssuance(db, issuer).start(() => {
        console.error(JSON.stringify({ event: 'student_issuance_worker_failed' }));
      });
    }
    const server = app.listen(config.port, config.host, () => {
      console.info(JSON.stringify({ event: 'listening', port: config.port }));
    });
    const cleanup = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      close().catch(() => {
        console.error(JSON.stringify({ event: 'shutdown_failed' }));
        process.exitCode = 1;
      });
    };
    const stop = () => server.close(cleanup);
    server.once('error', () => {
      console.error(JSON.stringify({ event: 'listen_failed' }));
      process.exitCode = 1;
      cleanup();
    });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    await close();
    throw error;
  }
}

start().catch((error: unknown) => {
  // Config and SMTP errors contain safe messages. Unexpected errors omit details.
  const message = error instanceof Error && /^(Invalid or missing environment settings:|SMTP connection)/.test(error.message)
    ? error.message : 'Backend could not start. For B4, check the generated contract, local services and issuer configuration.';
  console.error(JSON.stringify({ event: 'startup_failed', message }));
  process.exitCode = 1;
});
