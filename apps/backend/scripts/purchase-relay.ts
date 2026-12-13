import { accessSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDatabase } from '../src/db.ts';
import { loadPurchaseApiConfig, loadPurchaseRelayConfig, managedPurchaseDatabasePath, requireManagedRelayRoute } from '../src/purchase-relay-config.ts';
import { readConfiguredRelaySigningKey, readRelaySigningKey, relayVerificationKey } from '../src/purchase-relay-key.ts';
import { createPurchaseRelay, PurchaseRelayError } from '../src/purchase-relay.ts';
import { isFixtureDestination, usesFixtureRoute } from '../src/purchase-route.ts';

async function main() {
  const [command, permitId, ...extra] = process.argv.slice(2);
  if (command === 'public-key' && !permitId && !extra.length) {
    const path = process.env.PORTKEY_RELAY_SIGNING_KEY_FILE;
    if (!path) throw new Error('Missing relay key file setting');
    console.log(JSON.stringify({ verificationKey: relayVerificationKey(readRelaySigningKey(path)) }));
    return;
  }
  if ((command !== 'authorize' && command !== 'authorize-fixture') || !permitId || extra.length) {
    throw new Error('Invalid relay arguments');
  }

  const fixture = command === 'authorize-fixture' ? loadPurchaseRelayConfig(process.env) : undefined;
  const managed = fixture ? undefined : loadPurchaseApiConfig(process.env);
  const source = fixture ? {
    sourceNetwork: fixture.sourceNetwork,
    sourceGenesisHash: fixture.route.sourceGenesisHash,
    sourceContractAddress: fixture.route.sourceContractAddress,
  } : managed?.source;
  const config = fixture ?? managed?.relay;
  if (!config || !source) throw new Error('Configure the shared purchase route');
  if (managed?.relay) requireManagedRelayRoute(process.env, managed.relay);
  if (fixture && !isFixtureDestination(fixture.route)) throw new Error('Fixture authorization requires the published test destination');
  if ('verificationKey' in config && usesFixtureRoute({ ...config.route, verificationKey: config.verificationKey })) {
    throw new Error('Managed authorization requires the agreed Cardano destination and relay key');
  }
  const databasePath = fixture?.databasePath ?? managedPurchaseDatabasePath(process.env);
  const signingKey = 'verificationKey' in config ? readConfiguredRelaySigningKey(config.keyFile, config.verificationKey) :
    readRelaySigningKey(config.keyFile);
  const { createLocalRelayPermitReader } = await import('../../../contracts/midnight/src/relay-reader.ts');
  const readFinalizedPermit = createLocalRelayPermitReader(source);
  process.umask(0o077);
  if (fixture) mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  else accessSync(databasePath);
  const db = openDatabase(databasePath);
  try {
    const relay = createPurchaseRelay({ db, ...config, allowedEventIds: fixture?.allowedEventIds, readFinalizedPermit, signingKey });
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
