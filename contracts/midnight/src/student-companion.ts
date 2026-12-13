import { setTimeout as delay } from 'node:timers/promises';
import { decodePermitId } from '../../../packages/sdk/purchase-permit.ts';
import type {
  StudentPermitClaimResponse,
  StudentPermitLocateRequest,
  StudentPermitLocateResponse,
} from '../../../packages/shared-types/student-companion.ts';
import {
  deriveEventNullifier,
  deriveStudentCommitment,
  encodeEventId,
  encodeTierId,
} from './credential-witnesses.ts';
import { hash32 } from './finality.ts';
import { createLocalIndexer, localNetworkConfig, localNodeRpc, withLocalWallet } from './local-network.ts';
import {
  createPortkeyStudent,
  locatePurchasePermit,
  PurchaseAlreadyClaimedError,
  PurchasePermitSubmissionError,
  readConfirmedPortkey,
  readFinalizedPurchasePermit,
} from './portkey.ts';
import { StudentCompanionError, type StudentPermitProver } from './student-companion-http.ts';

const TRANSACTION_UNCERTAIN_WINDOW_MS = 960_000;

export type LiveMidnightStudentProverOptions = {
  proofServerUrl?: string;
  now?: () => number;
};

async function pollFinalizedPermit(
  node: string,
  indexer: ReturnType<typeof createLocalIndexer>,
  locator: { sourceGenesisHash: string; sourceContractAddress: string; permitId: string },
  minBlockHeight: number,
  timeoutMs: number,
) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const result = await readFinalizedPurchasePermit(node, indexer, locator);
    if (result.permit && result.block.height >= minBlockHeight) {
      return result;
    }
    if (Date.now() >= deadline) return result;
    await delay(1_500);
  }
}

export function createLiveMidnightStudentProver(
  options: LiveMidnightStudentProverOptions = {},
): StudentPermitProver {
  const issuerProofServer = localNetworkConfig().proofServer;
  const studentProofUrl = options.proofServerUrl ?? process.env.PORTKEY_STUDENT_PROOF_SERVER_URL ?? 'http://127.0.0.1:16300';
  const studentConfig = localNetworkConfig(studentProofUrl);
  if (studentConfig.proofServer === issuerProofServer) {
    throw new Error('PORTKEY_STUDENT_PROOF_SERVER_URL must use a dedicated loopback port distinct from the issuer proof server.');
  }
  const now = options.now ?? Date.now;
  const uncertainUntil = new Map<string, number>();

  return {
    proofServerUrl: studentConfig.proofServer,
    configured: Boolean(process.env.PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED?.trim()),

    async locate(input: StudentPermitLocateRequest): Promise<StudentPermitLocateResponse> {
      const chain = await localNodeRpc(studentConfig.node, 'system_chain').catch((error: unknown) => {
        throw new StudentCompanionError(503, 'MIDNIGHT_UNAVAILABLE', 'Local Midnight node is unavailable.', );
      });
      if (chain !== input.sourceNetwork) {
        throw new StudentCompanionError(409, 'DEPLOYMENT_MISMATCH', 'Local Midnight node network does not match event registration.');
      }
      const indexer = createLocalIndexer(studentConfig);
      try {
        const { block, permit } = await readFinalizedPurchasePermit(studentConfig.node, indexer, {
          sourceGenesisHash: input.sourceGenesisHash,
          sourceContractAddress: input.sourceContractAddress,
          permitId: input.permitId,
        });
        return permit
          ? { state: 'finalized', permit, finalizedBlock: block }
          : { state: 'not_found', finalizedBlock: block };
      } catch (error) {
        if (error instanceof StudentCompanionError) throw error;
        throw new StudentCompanionError(
          503,
          'MIDNIGHT_UNAVAILABLE',
          error instanceof Error ? error.message : 'Unable to read Midnight finalized state.',
        );
      } finally {
        await indexer.dispose();
      }
    },

    async claim(input): Promise<StudentPermitClaimResponse> {
      const request = {
        eventId: input.eventId,
        tierId: input.tierId,
        buyerPaymentKeyHash: input.buyerPaymentKeyHash,
      };
      const permitId = locatePurchasePermit(input.sourceContractAddress, request, input.secret);
      const locator = {
        sourceGenesisHash: input.sourceGenesisHash,
        sourceContractAddress: input.sourceContractAddress,
        permitId,
      };

      const chain = await localNodeRpc(studentConfig.node, 'system_chain').catch(() => {
        throw new StudentCompanionError(503, 'MIDNIGHT_UNAVAILABLE', 'Local Midnight node is unavailable.');
      });
      if (chain !== input.sourceNetwork) {
        throw new StudentCompanionError(409, 'DEPLOYMENT_MISMATCH', 'Local Midnight node network does not match event registration.');
      }
      const actualGenesis = hash32(await localNodeRpc(studentConfig.node, 'chain_getBlockHash', [0]));
      if (actualGenesis !== input.sourceGenesisHash) {
        throw new StudentCompanionError(409, 'DEPLOYMENT_MISMATCH', 'Local Midnight genesis hash does not match event registration.');
      }

      const indexer = createLocalIndexer(studentConfig);
      try {
        // Recover immediately if the deterministic permit already exists in finalized state.
        const existing = await readFinalizedPurchasePermit(studentConfig.node, indexer, locator);
        if (existing.permit) {
          uncertainUntil.delete(permitId);
          return {
            state: 'finalized',
            permitId,
            permit: existing.permit,
            finalizedBlock: existing.block,
            recovered: true,
          };
        }

        // Pre-flight check confirmed ledger state before generating a ZK proof.
        const confirmed = await readConfirmedPortkey(studentConfig.node, indexer, input.sourceContractAddress);
        const eventId = encodeEventId(input.eventId);
        const tierId = encodeTierId(input.tierId);
        const nullifier = deriveEventNullifier(input.sourceContractAddress, eventId, input.secret);
        if (confirmed.ledger.consumedNullifiers.member(nullifier)) {
          if (confirmed.ledger.purchasePermits.member(decodePermitId(permitId))) {
            const matched = await pollFinalizedPermit(studentConfig.node, indexer, locator, confirmed.block.height, 10_000);
            if (matched.permit) {
              uncertainUntil.delete(permitId);
              return {
                state: 'finalized',
                permitId,
                permit: matched.permit,
                finalizedBlock: matched.block,
                recovered: true,
              };
            }
          }
          throw new StudentCompanionError(409, 'EVENT_ALREADY_CLAIMED', 'Event already claimed');
        }
        const commitment = deriveStudentCommitment(input.secret);
        if (!confirmed.ledger.registeredCredentials.member(commitment)) {
          throw new StudentCompanionError(
            409,
            'CREDENTIAL_NOT_REGISTERED',
            'Your student commitment is not yet registered on this Midnight deployment.',
          );
        }
        const tierKey = { eventId, tierId };
        if (!confirmed.ledger.events.member(eventId) || !confirmed.ledger.ticketTiers.member(tierKey) ||
            !confirmed.ledger.ticketTiers.lookup(tierKey)) {
          throw new StudentCompanionError(409, 'TIER_NOT_ELIGIBLE', 'This event tier is not registered as student-eligible on Midnight.');
        }

        const guardedUntil = uncertainUntil.get(permitId);
        if (guardedUntil && now() < guardedUntil) {
          const recovered = await pollFinalizedPermit(studentConfig.node, indexer, locator, 0, 12_000);
          if (recovered.permit) {
            uncertainUntil.delete(permitId);
            return {
              state: 'finalized',
              permitId,
              permit: recovered.permit,
              finalizedBlock: recovered.block,
              recovered: true,
            };
          }
          throw new StudentCompanionError(
            503,
            'PERMIT_SUBMISSION_UNCERTAIN',
            'A previous Midnight permit submission for this ticket is still within its finality window. Retry status check shortly.',
          );
        }

        // Verify the dedicated student proof server before starting wallet sync & proving.
        const versionRes = await fetch(`${studentConfig.proofServer}/version`, {
          signal: AbortSignal.timeout(5_000),
          redirect: 'error',
        }).catch(() => null);
        if (!versionRes?.ok || (await versionRes.text()).trim() !== '9.0.2') {
          throw new StudentCompanionError(
            503,
            'PROOF_SERVER_UNAVAILABLE',
            `Dedicated student proof server (9.0.2) is unavailable at ${studentConfig.proofServer}.`,
          );
        }

        let claimReceipt: Awaited<ReturnType<ReturnType<typeof createPortkeyStudent>['claim']>>;
        try {
          claimReceipt = await withLocalWallet(async (wallet, cfg) => {
            const student = createPortkeyStudent(wallet, cfg, input.secret);
            try {
              return await student.claim(input.sourceContractAddress, request);
            } finally {
              await student.dispose();
            }
          }, studentConfig.proofServer);
        } catch (error) {
          if (error instanceof PurchaseAlreadyClaimedError) {
            throw new StudentCompanionError(409, 'EVENT_ALREADY_CLAIMED', error.message);
          }
          if (error instanceof PurchasePermitSubmissionError) {
            uncertainUntil.set(permitId, now() + TRANSACTION_UNCERTAIN_WINDOW_MS);
            throw new StudentCompanionError(503, 'PERMIT_SUBMISSION_UNCERTAIN', error.message);
          }
          throw error;
        }

        const finalized = await pollFinalizedPermit(
          studentConfig.node,
          indexer,
          locator,
          claimReceipt.blockHeight,
          75_000,
        );
        if (!finalized.permit) {
          uncertainUntil.set(permitId, now() + TRANSACTION_UNCERTAIN_WINDOW_MS);
          throw new StudentCompanionError(
            503,
            'PERMIT_SUBMISSION_UNCERTAIN',
            'Midnight transaction succeeded but canonical finality confirmation timed out. Retry status check.',
          );
        }
        uncertainUntil.delete(permitId);
        return {
          state: 'finalized',
          permitId,
          permit: finalized.permit,
          finalizedBlock: finalized.block,
          recovered: false,
          txId: claimReceipt.txId,
        };
      } finally {
        await indexer.dispose();
      }
    },
  };
}
