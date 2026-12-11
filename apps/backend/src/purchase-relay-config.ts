import { z } from 'zod';
import { encodeUuid } from '../../../packages/sdk/purchase-permit.ts';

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
