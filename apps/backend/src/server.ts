import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { connectSmtp } from './mail.ts';
import { prepareBlockchainServices } from './blockchain-services.ts';
import { prepareCardanoService } from './cardano/routes.ts';
import { cardanoGateSessions } from './cardano/ownership-provider.ts';
import { cardanoGateRedemption } from './cardano/redemption-service.ts';
import { startGateRedemptionWorker } from './gate-redemption-worker.ts';
import { createStudentIssuance } from './student-issuance.ts';

async function start() {
  const config = loadConfig(process.env);
  const mailer = await connectSmtp(config.smtp);
  process.umask(0o077);
  if (config.databasePath !== ':memory:') mkdirSync(dirname(config.databasePath), { recursive: true, mode: 0o700 });
  const db = openDatabase(config.databasePath);
  let blockchain: Awaited<ReturnType<typeof prepareBlockchainServices>> | undefined;
  let stopRegistrations: (() => Promise<void>) | undefined;
  let stopStudentWorker: (() => Promise<void>) | undefined;
  let stopRedemptionWorker: (() => Promise<void>) | undefined;
  let stoppingWorkers: Promise<PromiseSettledResult<void | undefined>[]> | undefined;

  function stopWorkers() {
    return stoppingWorkers ??= Promise.allSettled([stopRedemptionWorker?.(), stopStudentWorker?.(), stopRegistrations?.()]);
  }

  async function close() {
    try {
      const stopped = await stopWorkers();
      await blockchain?.close();
      if (stopped.some((result) => result.status === 'rejected')) throw new Error('Backend worker shutdown failed');
    } finally {
      db.close();
    }
  }

  try {
    const log = (event: string) => console.error(JSON.stringify({ event }));
    const cardano = await prepareCardanoService(process.env, log);
    blockchain = await prepareBlockchainServices(db, config, process.env, log, cardano.client ? cardano.config : undefined);
    const gateRedemption = cardanoGateRedemption(process.env, db, cardano, blockchain.purchases, log);
    const app = createApp({
      ...config, db, mailer, studentEligibility: blockchain.studentEligibility, purchases: blockchain.purchases, cardano,
      gateSessions: cardanoGateSessions(db, cardano.config, blockchain.purchases, cardano.evidence), gateRedemption,
    });
    if (blockchain.studentIssuer) {
      stopStudentWorker = createStudentIssuance(db, blockchain.studentIssuer).start(() => log('student_issuance_worker_failed'));
    }
    const server = app.listen(config.port, config.host, () => {
      console.info(JSON.stringify({ event: 'listening', port: config.port }));
      if (!stoppingWorkers) {
        stopRegistrations = app.locals.eventRegistration.start(() => log('event_registration_worker_failed'));
      }
      if (gateRedemption && !stoppingWorkers) {
        stopRedemptionWorker = startGateRedemptionWorker(
          () => app.locals.gateRedemption.processOne(), () => log('gate_redemption_worker_failed'));
      }
    });
    const cleanup = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      close().catch(() => {
        console.error(JSON.stringify({ event: 'shutdown_failed' }));
        process.exitCode = 1;
      });
    };
    const stop = () => {
      void stopWorkers();
      server.close(cleanup);
    };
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
    ? error.message : 'Backend could not start. Check the application configuration and database.';
  console.error(JSON.stringify({ event: 'startup_failed', message }));
  process.exitCode = 1;
});
