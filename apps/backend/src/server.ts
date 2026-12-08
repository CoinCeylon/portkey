import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { connectSmtp } from './mail.ts';

async function start() {
  const config = loadConfig(process.env);
  const mailer = await connectSmtp(config.smtp);
  process.umask(0o077);
  if (config.databasePath !== ':memory:') mkdirSync(dirname(config.databasePath), { recursive: true, mode: 0o700 });
  const db = openDatabase(config.databasePath);
  const server = createApp({ ...config, db, mailer }).listen(config.port, config.host, () => {
    console.info(JSON.stringify({ event: 'listening', port: config.port }));
  });
  server.once('error', () => {
    console.error(JSON.stringify({ event: 'listen_failed' }));
    db.close();
    process.exitCode = 1;
  });
  const stop = () => server.close(() => db.close());
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

start().catch((error: unknown) => {
  // Config and SMTP errors contain safe messages. Unexpected errors omit details.
  const message = error instanceof Error && /^(Invalid or missing environment settings:|SMTP connection)/.test(error.message)
    ? error.message : 'Backend could not start';
  console.error(JSON.stringify({ event: 'startup_failed', message }));
  process.exitCode = 1;
});
