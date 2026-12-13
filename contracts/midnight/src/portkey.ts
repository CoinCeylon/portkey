import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { ContractAddress, SigningKey } from '@midnight-ntwrk/compact-runtime';
import { deployContract, submitCallTx, submitCallTxAsync } from '@midnightntwrk/midnight-js/contracts';
import { CompiledContract } from '@midnightntwrk/midnight-js/protocol/v9';
import { SucceedEntirely, type BlockHashConfig, type MidnightProvider, type PublicDataProvider } from '@midnightntwrk/midnight-js/types';
import type { LocalTestConfiguration, MidnightWalletProvider } from '@midnightntwrk/testkit-js';
import { decodeBuyerPaymentKeyHash, decodePermitId, decodeUuid } from '../../../packages/sdk/purchase-permit.ts';
import { PURCHASE_PERMIT_VERSION, type PurchasePermitV1 } from '../../../packages/shared-types/purchase-permit.ts';
import { Contract, ledger, type ProvableCircuits } from '../managed/portkey/contract/index.js';
import {
  deriveEventNullifier,
  deriveIssuerCommitment,
  derivePurchasePermitId,
  deriveStudentCommitment,
  encodeEventId,
  encodeTierId,
  findMembershipPath,
  portkeyWitnesses,
  type IssuerState,
  type PortkeyPrivateState,
} from './credential-witnesses.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { MidnightNotSubmitted, withFeeWallet } from './fee-wallet.ts';
import { hash32, indexedFinalizedBlock } from './finality.ts';
import { createLocalProviders, localNodeRpc, readLocalContractState } from './local-network.ts';

const artifacts = fileURLToPath(new URL('../managed/portkey', import.meta.url));
const compiledPortkey = CompiledContract.make('Portkey', Contract<PortkeyPrivateState>).pipe(
  CompiledContract.withWitnesses(portkeyWitnesses),
  CompiledContract.withCompiledFileAssets(artifacts),
);
const privateStateId = 'portkey';
type CircuitId = keyof ProvableCircuits<PortkeyPrivateState>;

export async function readPortkeyLedger(indexer: PublicDataProvider, address: ContractAddress, block?: BlockHashConfig) {
  return ledger(await readLocalContractState(indexer, address, block));
}

export async function readConfirmedPortkey(node: string, indexer: PublicDataProvider, address: ContractAddress) {
  const { height, hash, indexedHash } = await indexedFinalizedBlock(node, indexer);
  const state = await readPortkeyLedger(indexer, address, { type: 'blockHash', blockHash: indexedHash });
  return { ledger: state, block: { height, hash } };
}

type PermitLocator = Pick<PurchasePermitV1, 'sourceGenesisHash' | 'sourceContractAddress' | 'permitId'>;

export async function readFinalizedPurchasePermit(
  node: string, indexer: PublicDataProvider, locator: PermitLocator,
) {
  const { sourceGenesisHash, sourceContractAddress, permitId } = locator;
  const key = decodePermitId(permitId);
  if (hash32(sourceContractAddress) !== sourceContractAddress) throw new Error('Invalid source contract address');
  if (hash32(await localNodeRpc(node, 'chain_getBlockHash', [0])) !== sourceGenesisHash) {
    throw new Error('Unexpected Midnight source genesis hash');
  }
  const { ledger: state, block } = await readConfirmedPortkey(node, indexer, sourceContractAddress);
  if (state.permitProtocolVersion !== BigInt(PURCHASE_PERMIT_VERSION)) throw new Error('Unsupported permit protocol');
  if (!state.purchasePermits.member(key)) return { block, permit: undefined };
  const record = state.purchasePermits.lookup(key);
  if (record.protocolVersion !== BigInt(PURCHASE_PERMIT_VERSION) || record.quantity !== 1n ||
      !timingSafeEqual(record.permitId, key)) {
    throw new Error('Invalid purchase permit record');
  }
  const tier = { eventId: record.eventId, tierId: record.tierId };
  if (!state.events.member(record.eventId) || !state.ticketTiers.member(tier) || !state.ticketTiers.lookup(tier)) {
    throw new Error('Purchase permit does not belong to a registered student tier');
  }
  const permit: PurchasePermitV1 = {
    sourceGenesisHash, sourceContractAddress, permitId,
    protocolVersion: PURCHASE_PERMIT_VERSION, quantity: 1,
    eventId: decodeUuid(record.eventId), tierId: decodeUuid(record.tierId),
    buyerPaymentKeyHash: Buffer.from(record.buyerPaymentKeyHash).toString('hex'),
  };
  return { block, permit };
}

export type PurchaseRequest = Pick<PurchasePermitV1, 'eventId' | 'tierId' | 'buyerPaymentKeyHash'>;

function purchaseClaimInputs(address: ContractAddress, request: PurchaseRequest, secret: Uint8Array) {
  if (hash32(address) !== address) throw new Error('Invalid source contract address');
  const eventId = encodeEventId(request.eventId);
  const tierId = encodeTierId(request.tierId);
  const buyer = decodeBuyerPaymentKeyHash(request.buyerPaymentKeyHash);
  const nullifier = deriveEventNullifier(address, eventId, secret);
  const id = Buffer.from(derivePurchasePermitId(address, eventId, tierId, buyer, nullifier)).toString('hex');
  return { eventId, tierId, buyer, nullifier, id };
}

export function locatePurchasePermit(address: ContractAddress, request: PurchaseRequest, secret: Uint8Array) {
  return purchaseClaimInputs(address, request, secret).id;
}

export class PurchasePermitSubmissionError extends Error {
  readonly permitId: string;
  readonly txId?: string;

  constructor(permitId: string, message: string, txId?: string) {
    super(message);
    this.permitId = permitId;
    this.txId = txId;
  }
}

export class PurchaseAlreadyClaimedError extends Error {
  constructor() {
    super('Event already claimed');
  }
}

function createIdentityProviders(wallet: MidnightWalletProvider, config: LocalTestConfiguration) {
  const proofOrigin = new URL(config.proofServer);
  if (proofOrigin.origin !== config.proofServer || proofOrigin.protocol !== 'http:' ||
      proofOrigin.hostname !== '127.0.0.1' || config.networkId !== 'undeployed') {
    throw new Error('Portkey witnesses require a trusted loopback proof server on the local devnet');
  }
  return createLocalProviders<CircuitId, PortkeyPrivateState>(wallet, config, artifacts);
}

// Serialize proving and spending across the issuer, recovery CLI and paired companion.
// Fence the real wallet send, then hold the reservation until canonical inclusion.
// A lost confirmation must not erase the ID already acknowledged by the node.
function guardedCall(providers: ReturnType<typeof createIdentityProviders>, config: LocalTestConfiguration,
  send: (provider: MidnightProvider) => Promise<{ txId: string }>, onSubmitted?: (txId: string) => void) {
  return withFeeWallet(async (beforeSend, finalized) => {
    const wallet = providers.midnightProvider;
    const { txId } = await send({
      supportedEras: wallet.supportedEras,
      submitTx(tx) {
        beforeSend();
        return wallet.submitTx(tx);
      },
    });
    try {
      onSubmitted?.(txId);
      const indexer = providers.publicDataProvider;
      const receipt = await indexer.watchForTxData(txId, { maxWaitMs: 120_000 });
      for (let i = 0; i < 30; i++) {
        const block = await indexedFinalizedBlock(config.node, indexer);
        if (block.height >= receipt.blockHeight) {
          const canonical = hash32(await localNodeRpc(config.node, 'chain_getBlockHash', [receipt.blockHeight]));
          if (canonical === hash32(receipt.blockHash)) finalized();
          break;
        }
        await delay(1_000);
      }
      return { txId, receipt };
    } catch {
      return { txId, receipt: undefined };
    }
  });
}

function copySecret(secret: Uint8Array): Uint8Array {
  if (secret.length !== 32) throw new Error('Expected a 32-byte secret');
  return new Uint8Array(secret);
}

export function createPortkeyIssuer(wallet: MidnightWalletProvider, config: LocalTestConfiguration, secret: Uint8Array) {
  const state: IssuerState = { role: 'issuer', secret: copySecret(secret) };
  const providers = createIdentityProviders(wallet, config);
  const registerOptions = (address: ContractAddress, commitment: Uint8Array) => ({
    compiledContract: compiledPortkey, contractAddress: address, privateStateId,
    circuitId: 'registerCredential' as const, args: [commitment] as [Uint8Array],
  });
  function eventOptions(address: ContractAddress, eventId: bigint) {
    decodeUuid(eventId);
    return {
      compiledContract: compiledPortkey, contractAddress: address, privateStateId,
      circuitId: 'registerEvent' as const, args: [eventId] as [bigint],
    };
  }
  function tierOptions(address: ContractAddress, eventId: bigint, tierId: bigint, studentEligible: boolean) {
    decodeUuid(eventId);
    decodeUuid(tierId);
    return {
      compiledContract: compiledPortkey, contractAddress: address, privateStateId,
      circuitId: 'registerTier' as const, args: [eventId, tierId, studentEligible] as [bigint, bigint, boolean],
    };
  }
  const issuerCommitment = deriveIssuerCommitment(state.secret);
  return {
    indexer: providers.publicDataProvider,
    dispose: () => providers.publicDataProvider.dispose(),
    authorizes(commitment: Uint8Array) {
      return commitment.length === issuerCommitment.length && timingSafeEqual(commitment, issuerCommitment);
    },
    async deploy(signingKey?: SigningKey) {
      const result = await deployContract(providers, {
        compiledContract: compiledPortkey, privateStateId, initialPrivateState: state, signingKey,
      });
      return result.deployTxData.public;
    },
    async registerCredential(address: ContractAddress, commitment: Uint8Array) {
      await providers.privateStateProvider.forContract(address).set(privateStateId, state);
      const result = await submitCallTx(providers, registerOptions(address, commitment));
      return result.public;
    },
    async submitCredential(address: ContractAddress, commitment: Uint8Array) {
      // This circuit has no private-state updates to commit after confirmation.
      await providers.privateStateProvider.forContract(address).set(privateStateId, state);
      const { txId } = await guardedCall(providers, config, (midnightProvider) =>
        submitCallTxAsync({ ...providers, midnightProvider }, registerOptions(address, commitment)));
      return txId;
    },
    async registerEvent(address: ContractAddress, eventId: bigint) {
      await providers.privateStateProvider.forContract(address).set(privateStateId, state);
      const result = await submitCallTx(providers, eventOptions(address, eventId));
      return result.public;
    },
    async registerTier(address: ContractAddress, eventId: bigint, tierId: bigint, studentEligible: boolean) {
      await providers.privateStateProvider.forContract(address).set(privateStateId, state);
      const result = await submitCallTx(providers, tierOptions(address, eventId, tierId, studentEligible));
      return result.public;
    },
    async submitEvent(address: ContractAddress, eventId: bigint, onSubmitted?: (txId: string) => void) {
      await providers.privateStateProvider.forContract(address).set(privateStateId, state);
      return (await guardedCall(providers, config, (midnightProvider) =>
        submitCallTxAsync({ ...providers, midnightProvider }, eventOptions(address, eventId)), onSubmitted)).txId;
    },
    async submitTier(address: ContractAddress, eventId: bigint, tierId: bigint, studentEligible: boolean,
      onSubmitted?: (txId: string) => void) {
      await providers.privateStateProvider.forContract(address).set(privateStateId, state);
      return (await guardedCall(providers, config, (midnightProvider) =>
        submitCallTxAsync({ ...providers, midnightProvider }, tierOptions(address, eventId, tierId, studentEligible)), onSubmitted)).txId;
    },
  };
}

export function createPortkeyStudent(wallet: MidnightWalletProvider, config: LocalTestConfiguration, secret: Uint8Array) {
  const studentSecret = copySecret(secret);
  const commitment = deriveStudentCommitment(studentSecret);
  const providers = createIdentityProviders(wallet, config);
  return {
    dispose() {
      studentSecret.fill(0);
      return providers.publicDataProvider.dispose();
    },
    async claim(address: ContractAddress, request: PurchaseRequest) {
      const { eventId, tierId, buyer, nullifier, id: permitId } = purchaseClaimInputs(address, request, studentSecret);
      const ledger = await readPortkeyLedger(providers.publicDataProvider, address);
      if (ledger.permitProtocolVersion !== BigInt(PURCHASE_PERMIT_VERSION)) throw new Error('Unsupported permit protocol');
      if (!ledger.events.member(eventId)) throw new Error('Unknown event');
      const tier = { eventId, tierId };
      if (!ledger.ticketTiers.member(tier)) throw new Error('Unknown tier');
      if (!ledger.ticketTiers.lookup(tier)) throw new Error('Tier is not student eligible');
      if (ledger.consumedNullifiers.member(nullifier)) throw new PurchaseAlreadyClaimedError();
      const path = findMembershipPath(ledger, commitment);
      const states = providers.privateStateProvider.forContract(address);
      const claimStateId = randomUUID();
      await states.set(claimStateId, { role: 'student', secret: studentSecret, path });
      let txId: string | undefined;
      let receipt;
      try {
        // Claims make no private-state updates. Preserve the acknowledged ID if the watch fails.
        ({ txId, receipt } = await guardedCall(providers, config, (midnightProvider) =>
          submitCallTxAsync({ ...providers, midnightProvider }, {
            compiledContract: compiledPortkey, contractAddress: address, privateStateId: claimStateId,
            circuitId: 'claimPurchasePermit', args: [eventId, tierId, buyer],
          })));
        if (!receipt) throw new Error('Confirmation unavailable');
      } catch (error) {
        if (error instanceof MidnightNotSubmitted) throw error;
        throw new PurchasePermitSubmissionError(
          permitId, 'Purchase permit outcome is uncertain. Check finalized state for the same permit before retrying.', txId,
        );
      } finally {
        await states.remove(claimStateId);
      }
      if (receipt.era !== 'v9' || receipt.status !== SucceedEntirely) {
        throw new PurchasePermitSubmissionError(
          permitId, 'Purchase permit transaction did not report full Ledger 9 success. Reconcile finalized state before retrying.', txId,
        );
      }
      return { ...receipt, permitId };
    },
  };
}
