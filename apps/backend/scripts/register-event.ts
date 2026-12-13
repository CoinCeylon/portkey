import { accessSync } from 'node:fs';
import { openEventIssuer } from '../../../contracts/midnight/src/event-issuer.ts';
import { openDatabase } from '../src/db.ts';
import { createEventRegistration, matchesPurchaseSource, registrationRow } from '../src/event-registration.ts';
import { uuid } from '../src/events.ts';
import { readConfiguredRelaySigningKey } from '../src/purchase-relay-key.ts';
import { loadPurchaseApiConfig, managedPurchaseDatabasePath, requireManagedRelayRoute } from '../src/purchase-relay-config.ts';

async function main() {
  const [eventId, retry, ...extra] = process.argv.slice(2);
  const { source, relay } = loadPurchaseApiConfig(process.env);
  const path = managedPurchaseDatabasePath(process.env);
  const secretHex = process.env.PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX ?? process.env.PORTKEY_EVENT_ISSUER_SECRET_HEX;
  if ((retry && retry !== '--retry-expired') || (process.env.PORTKEY_EVENT_ISSUER_SECRET_HEX &&
      secretHex?.toLowerCase() !== process.env.PORTKEY_EVENT_ISSUER_SECRET_HEX.toLowerCase())) throw new Error();
  if (!uuid.safeParse(eventId).success || extra.length || !source ||
      !secretHex || !/^[a-f0-9]{64}$/i.test(secretHex)) {
    throw new Error('Invalid event registration arguments or operator configuration');
  }
  process.umask(0o077);
  accessSync(path);
  const db = openDatabase(path);
  const secret = Buffer.from(secretHex, 'hex');
  try {
    const row = registrationRow(db, eventId);
    if (!row || !matchesPurchaseSource(row, source)) throw new Error('Owner registration request or configured source is unavailable');
    const registration = createEventRegistration(db, source);
    if (relay) {
      requireManagedRelayRoute(process.env, relay);
      readConfiguredRelaySigningKey(relay.keyFile, relay.verificationKey);
      registration.pinRoute(eventId, { ...relay.route, verificationKey: relay.verificationKey });
    }
    if (row.state === 'registered' || row.state === 'conflict') {
      console.log(JSON.stringify(registration.status(eventId)));
      return;
    }
    let issuer: Awaited<ReturnType<typeof openEventIssuer>> | undefined;
    try {
      const status = await registration.register(eventId, {
        async inspect(id, tiers) {
          issuer ??= await openEventIssuer(source, secret);
          secret.fill(0);
          return issuer.inspect(id, tiers);
        },
        async submit(id, tier, onSubmitted) {
          if (!issuer) throw new Error('Issuer is unavailable');
          return issuer.submit(id, tier, onSubmitted);
        },
      }, undefined, retry === '--retry-expired');
      console.log(JSON.stringify(status));
    } finally {
      await issuer?.close();
    }
  } finally {
    secret.fill(0);
    db.close();
  }
}

main().catch(() => {
  console.error('Event registration failed. Check the owner request, pinned source and local issuer configuration.');
  process.exitCode = 1;
});
