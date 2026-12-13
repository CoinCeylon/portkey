import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { connectSmtp } from './mail.ts';
import { prepareBlockchainServices } from './blockchain-services.ts';
import { prepareCardanoService } from './cardano/routes.ts';
import { cardanoGateSessions } from './cardano/ownership-provider.ts';
import { createStudentIssuance } from './student-issuance.ts';

async function start() {
  const config = loadConfig(process.env);
  const mailer = await connectSmtp(config.smtp);
  process.umask(0o077);
  if (config.databasePath !== ':memory:') mkdirSync(dirname(config.databasePath), { recursive: true, mode: 0o700 });
  const db = openDatabase(config.databasePath);
  let blockchain: Awaited<ReturnType<typeof prepareBlockchainServices>> | undefined;
  let stopWorker: (() => Promise<void>) | undefined;

  async function close() {
    try {
      await stopWorker?.();
      await blockchain?.close();
    } finally {
      db.close();
    }
  }

  try {
    const log = (event: string) => console.error(JSON.stringify({ event }));
    const cardano = await prepareCardanoService(process.env, log);
    blockchain = await prepareBlockchainServices(db, config, process.env, log, cardano.client ? cardano.config : undefined);
    const app = createApp({
      ...config, db, mailer, studentEligibility: blockchain.studentEligibility, purchases: blockchain.purchases, cardano,
      gateSessions: cardanoGateSessions(db, cardano.config, blockchain.purchases, cardano.evidence),
    });
    if (blockchain.studentIssuer) {
      stopWorker = createStudentIssuance(db, blockchain.studentIssuer).start(() => log('student_issuance_worker_failed'));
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
    ? error.message : 'Backend could not start. Check the application configuration and database.';
  console.error(JSON.stringify({ event: 'startup_failed', message }));
  process.exitCode = 1;
});
