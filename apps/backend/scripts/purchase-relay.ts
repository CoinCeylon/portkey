import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDatabase } from '../src/db.ts';
import { loadPurchaseRelayConfig } from '../src/purchase-relay-config.ts';
import { readRelaySigningKey, relayVerificationKey } from '../src/purchase-relay-key.ts';
import { createPurchaseRelay, PurchaseRelayError } from '../src/purchase-relay.ts';

async function main() {
  const [command, permitId, ...extra] = process.argv.slice(2);
  if (command === 'public-key' && !permitId && !extra.length) {
    const path = process.env.PORTKEY_RELAY_SIGNING_KEY_FILE;
    if (!path) throw new Error('Missing relay key file setting');
    console.log(JSON.stringify({ verificationKey: relayVerificationKey(readRelaySigningKey(path)) }));
    return;
  }
  if (command !== 'authorize' || !permitId || extra.length) {
    throw new Error('Invalid relay arguments');
  }

  const config = loadPurchaseRelayConfig(process.env);
  const signingKey = readRelaySigningKey(config.keyFile);
  const { createLocalRelayPermitReader } = await import('../../../contracts/midnight/src/relay-reader.ts');
  const readFinalizedPermit = createLocalRelayPermitReader({
    sourceNetwork: config.sourceNetwork,
    sourceGenesisHash: config.route.sourceGenesisHash,
    sourceContractAddress: config.route.sourceContractAddress,
  });
  process.umask(0o077);
  mkdirSync(dirname(config.databasePath), { recursive: true, mode: 0o700 });
  const db = openDatabase(config.databasePath);
  try {
    const relay = createPurchaseRelay({ db, ...config, readFinalizedPermit, signingKey });
    console.log(JSON.stringify(await relay.authorize(permitId)));
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  if (error instanceof PurchaseRelayError) {
    console.error(JSON.stringify({ error: error.code, message: error.message }));
  } else {
    console.error('Relay command failed. Check the arguments, relay-only configuration, key file and SQLite path.');
  }
  process.exitCode = 1;
});
