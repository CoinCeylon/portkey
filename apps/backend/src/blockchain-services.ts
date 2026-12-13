import type { DatabaseSync } from 'node:sqlite';
import { requireLivePurchaseRoute, type CardanoConfig } from './cardano/config.ts';
import { loadPurchaseApiConfig, managedPurchaseDatabasePath } from './purchase-relay-config.ts';
import { readConfiguredRelaySigningKey } from './purchase-relay-key.ts';
import { createPurchaseRelay, type FinalizedPermitReader } from './purchase-relay.ts';
import { purchaseDeployment, usesFixtureRoute, type PurchaseSource } from './purchase-route.ts';
import type { PurchaseApiOptions } from './purchases.ts';
import { pinStudentCredentialConfiguration, type StudentEligibilityOptions } from './student-eligibility.ts';
import type { StudentIssuer } from './student-issuance.ts';

type OpenIssuer = StudentIssuer & { close(): Promise<void> };
type MidnightIssuerModule = {
  readLocalIssuerDeployment(address: string): Promise<string>;
  openMidnightIssuer(address: string, secret: Uint8Array, deployment?: string, requirePurchaseProtocol?: boolean): Promise<OpenIssuer>;
};

export async function prepareBlockchainServices(db: DatabaseSync, config: {
  databasePath: string;
  authKey: Buffer;
  student?: Omit<StudentEligibilityOptions, 'deployment'> & { address: string; issuerSecret: Buffer };
}, env: NodeJS.ProcessEnv, log: (event: string) => void, cardano?: CardanoConfig) {
  let purchaseConfig: ReturnType<typeof loadPurchaseApiConfig> = { source: undefined, relay: undefined };
  try {
    purchaseConfig = loadPurchaseApiConfig(env);
  } catch {
    log('purchase_configuration_unavailable');
  }

  let studentEligibility: StudentEligibilityOptions | undefined;
  let studentIssuer: StudentIssuer | undefined;
  let openIssuer: OpenIssuer | undefined;
  const student = config.student;
  const source = purchaseConfig.source;
  if (student) {
    try {
      const { address, issuerSecret } = student;
      const moduleUrl = new URL('../../../contracts/midnight/src/backend-issuer.ts', import.meta.url);
      const loadIssuer = async (): Promise<MidnightIssuerModule> => import(moduleUrl.href);
      const purchaseSource = source?.sourceContractAddress === student.address ? source : undefined;
      const stored = db.prepare('SELECT deployment FROM student_credential_configuration WHERE singleton = 1').get()?.deployment;
      const deployment = purchaseSource ? purchaseDeployment(purchaseSource) :
        typeof stored === 'string' ? stored : await (await loadIssuer()).readLocalIssuerDeployment(student.address);
      if (!deployment.startsWith('undeployed1:') || !deployment.endsWith(`:${student.address}`)) {
        throw new Error('Student credential configuration does not match this deployment');
      }
      const eligibility = { domains: student.domains, emailKey: student.emailKey, deployment };
      pinStudentCredentialConfiguration(db, config.authKey, eligibility);
      studentEligibility = eligibility;
      async function useIssuer<T>(run: (issuer: OpenIssuer) => Promise<T>) {
        try {
          openIssuer ??= await (await loadIssuer()).openMidnightIssuer(
            address, issuerSecret, deployment, Boolean(purchaseSource),
          );
          return await run(openIssuer);
        } catch (error) {
          const failed = openIssuer;
          openIssuer = undefined;
          await failed?.close().catch(() => log('student_issuer_close_failed'));
          throw error;
        }
      }
      studentIssuer = {
        deployment,
        inspect: (commitment) => useIssuer((issuer) => issuer.inspect(commitment)),
        submit: (commitment) => useIssuer((issuer) => issuer.submit(commitment)),
      };
    } catch {
      student.issuerSecret.fill(0);
      log('student_issuance_unavailable');
    }
  }

  const purchases: PurchaseApiOptions = { source };
  if (source && purchaseConfig.relay) {
    try {
      if (studentEligibility?.deployment !== purchaseDeployment(source)) throw new Error('Student deployment mismatch');
      managedPurchaseDatabasePath({ ...env, DATABASE_PATH: config.databasePath });
      const { keyFile, route, verificationKey, ttlMs } = purchaseConfig.relay;
      if (!cardano || usesFixtureRoute({ ...route, verificationKey })) throw new Error('Cardano Preprod route unavailable');
      requireLivePurchaseRoute(cardano, { ...route, verificationKey });
      const signingKey = readConfiguredRelaySigningKey(keyFile, verificationKey);
      const moduleUrl = new URL('../../../contracts/midnight/src/relay-reader.ts', import.meta.url);
      const { createLocalRelayPermitReader }: {
        createLocalRelayPermitReader(source: PurchaseSource): FinalizedPermitReader;
      } = await import(moduleUrl.href);
      purchases.relay = createPurchaseRelay({
        db, route, ttlMs, signingKey, readFinalizedPermit: createLocalRelayPermitReader(source),
      });
      if (student && studentIssuer && student.address === source.sourceContractAddress) {
        // Share the verified credential issuer. Never accept a second HTTP-supplied authority.
        const { issuerSecret } = student;
        purchases.openEventIssuer = async () => {
          const url = new URL('../../../contracts/midnight/src/event-issuer.ts', import.meta.url);
          const { openEventIssuer }: {
            openEventIssuer(source: PurchaseSource, secret: Uint8Array):
              ReturnType<NonNullable<PurchaseApiOptions['openEventIssuer']>>;
          } = await import(url.href);
          return openEventIssuer(source, issuerSecret);
        };
      }
    } catch {
      log('purchase_relay_unavailable');
    }
  }

  return {
    studentEligibility, studentIssuer, purchases,
    async close() {
      try { await openIssuer?.close(); } finally { student?.issuerSecret.fill(0); }
    },
  };
}
