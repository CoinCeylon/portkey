import { z } from 'zod';
import { resolve } from 'node:path';
import { encodeUuid } from '../../../packages/sdk/purchase-permit.ts';
import { defaultDatabasePath } from './config.ts';
import { loadCardanoConfig, requireLivePurchaseRoute } from './cardano/config.ts';

export function requireManagedRelayRoute(input: NodeJS.ProcessEnv, relay: NonNullable<ReturnType<typeof loadPurchaseApiConfig>['relay']>) {
  requireLivePurchaseRoute(loadCardanoConfig(input), { ...relay.route, verificationKey: relay.verificationKey });
}

const hex32 = z.string().length(64).regex(/^[0-9a-f]+$/);
const hex28 = z.string().length(56).regex(/^[0-9a-f]+$/);
const schema = z.object({
  PORTKEY_RELAY_SOURCE_NETWORK: z.literal('undeployed1'),
  PORTKEY_RELAY_SOURCE_GENESIS_HASH: hex32,
  PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: hex32,
  PORTKEY_RELAY_DESTINATION_GENESIS_HASH: hex32,
  PORTKEY_RELAY_DESTINATION_POLICY_ID: hex28,
  PORTKEY_RELAY_EVENT_IDS: z.string().min(1),
  PORTKEY_RELAY_DB_PATH: z.string().min(1).refine((path) => path !== ':memory:'),
  PORTKEY_RELAY_SIGNING_KEY_FILE: z.string().min(1),
  PORTKEY_RELAY_TTL_MS: z.string().regex(/^[1-9][0-9]*$/).transform(Number).pipe(z.int().positive()).default(900_000),
});

export function loadPurchaseRelayConfig(input: NodeJS.ProcessEnv) {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid relay environment settings: ${fields.join(', ')}`);
  }
  const env = result.data;
  const allowedEventIds = env.PORTKEY_RELAY_EVENT_IDS.split(',').map((eventId) => eventId.trim());
  for (const eventId of allowedEventIds) encodeUuid(eventId, 'Configured relay event ID');
  return {
    sourceNetwork: env.PORTKEY_RELAY_SOURCE_NETWORK,
    route: {
      sourceGenesisHash: env.PORTKEY_RELAY_SOURCE_GENESIS_HASH,
      sourceContractAddress: env.PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS,
      destinationGenesisHash: env.PORTKEY_RELAY_DESTINATION_GENESIS_HASH,
      destinationPolicyId: env.PORTKEY_RELAY_DESTINATION_POLICY_ID,
    },
    allowedEventIds,
    databasePath: env.PORTKEY_RELAY_DB_PATH,
    keyFile: env.PORTKEY_RELAY_SIGNING_KEY_FILE,
    ttlMs: env.PORTKEY_RELAY_TTL_MS,
  };
}

const purchaseApiSchema = schema.pick({
  PORTKEY_RELAY_SOURCE_NETWORK: true, PORTKEY_RELAY_SOURCE_GENESIS_HASH: true,
  PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: true, PORTKEY_RELAY_DESTINATION_GENESIS_HASH: true,
  PORTKEY_RELAY_DESTINATION_POLICY_ID: true, PORTKEY_RELAY_SIGNING_KEY_FILE: true,
}).partial().extend({
  PORTKEY_RELAY_TTL_MS: schema.shape.PORTKEY_RELAY_TTL_MS,
  PORTKEY_PURCHASE_VERIFICATION_KEY: hex32.optional(),
}).superRefine((env, ctx) => {
  const fields = ['PORTKEY_RELAY_SOURCE_NETWORK', 'PORTKEY_RELAY_SOURCE_GENESIS_HASH',
    'PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS'] as const;
  if (fields.some((field) => env[field])) {
    for (const field of fields) {
      if (!env[field]) ctx.addIssue({ code: 'custom', path: [field], message: 'Purchase source configuration is incomplete' });
    }
  }
});

export function loadPurchaseApiConfig(input: NodeJS.ProcessEnv) {
  const result = purchaseApiSchema.safeParse(input);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid or missing environment settings: ${fields.join(', ')}`);
  }
  const env = result.data;
  const source = env.PORTKEY_RELAY_SOURCE_NETWORK && env.PORTKEY_RELAY_SOURCE_GENESIS_HASH &&
    env.PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS ? {
      sourceNetwork: env.PORTKEY_RELAY_SOURCE_NETWORK,
      sourceGenesisHash: env.PORTKEY_RELAY_SOURCE_GENESIS_HASH,
      sourceContractAddress: env.PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS,
    } : undefined;
  const relay = source && env.PORTKEY_RELAY_DESTINATION_GENESIS_HASH && env.PORTKEY_RELAY_DESTINATION_POLICY_ID &&
    env.PORTKEY_RELAY_SIGNING_KEY_FILE && env.PORTKEY_PURCHASE_VERIFICATION_KEY ? {
      route: {
        sourceGenesisHash: source.sourceGenesisHash, sourceContractAddress: source.sourceContractAddress,
        destinationGenesisHash: env.PORTKEY_RELAY_DESTINATION_GENESIS_HASH,
        destinationPolicyId: env.PORTKEY_RELAY_DESTINATION_POLICY_ID,
      },
      ttlMs: env.PORTKEY_RELAY_TTL_MS,
      keyFile: env.PORTKEY_RELAY_SIGNING_KEY_FILE,
      verificationKey: env.PORTKEY_PURCHASE_VERIFICATION_KEY,
    } : undefined;
  return { source, relay };
}

export function managedPurchaseDatabasePath(input: NodeJS.ProcessEnv) {
  const path = input.DATABASE_PATH ?? defaultDatabasePath;
  if (!path || path === ':memory:') throw new Error('Managed purchases require the application SQLite file');
  const shared = resolve(path);
  if (input.PORTKEY_RELAY_DB_PATH && resolve(input.PORTKEY_RELAY_DB_PATH) !== shared) {
    throw new Error('Managed relay and HTTP must use the same DATABASE_PATH');
  }
  return shared;
}
