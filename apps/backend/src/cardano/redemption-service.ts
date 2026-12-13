import type { DatabaseSync } from 'node:sqlite';
import { CARDANO_PREPROD_CONFIRMATION_DEPTH } from '../../../../packages/shared-types/cardano.ts';
import type { GateRedemptionOptions } from '../gate-redemption.ts';
import type { PurchaseApiOptions } from '../purchases.ts';
import { CARDANO_PREPROD_GENESIS_HASH } from './config.ts';
import { CARDANO_PREPARATION_TIMEOUT_MS, createCardanoTicketRedemptionProvider } from './redemption-provider.ts';
import type { PreparedCardanoService } from './routes.ts';

export function cardanoGateRedemption(env: NodeJS.ProcessEnv, db: DatabaseSync, service: PreparedCardanoService,
  purchases: PurchaseApiOptions, log: (event: string) => void): GateRedemptionOptions | undefined {
  if (!env.CARDANO_REDEMPTION_ENABLED || env.CARDANO_REDEMPTION_ENABLED === 'false') return;
  const { config, client, provider, evidence, relayer, queue } = service;
  const databaseFile = db.prepare("SELECT file FROM pragma_database_list WHERE name = 'main'").get()?.file;
  if (env.CARDANO_REDEMPTION_ENABLED !== 'true' || !databaseFile || !client || !provider || !evidence || !relayer || !queue ||
      !config.policyId || !config.scriptAddress || !config.scriptCbor || config.relayerPkh !== relayer.pkh ||
      config.destinationGenesisHash !== CARDANO_PREPROD_GENESIS_HASH) {
    log('cardano_redemption_configuration_unavailable');
    return;
  }
  return {
    route: { destinationGenesisHash: config.destinationGenesisHash, policyId: config.policyId },
    provider: createCardanoTicketRedemptionProvider({ db, config, purchases, evidence, mesh: provider, relayer, queue }),
    minimumConfirmations: CARDANO_PREPROD_CONFIRMATION_DEPTH,
    preparationTimeoutMs: CARDANO_PREPARATION_TIMEOUT_MS,
  };
}
