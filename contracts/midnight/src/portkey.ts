import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { ContractAddress } from '@midnight-ntwrk/compact-runtime';
import { deployContract, submitCallTx, submitCallTxAsync } from '@midnightntwrk/midnight-js/contracts';
import { CompiledContract } from '@midnightntwrk/midnight-js/protocol/v9';
import type { BlockHashConfig, PublicDataProvider } from '@midnightntwrk/midnight-js/types';
import type { LocalTestConfiguration, MidnightWalletProvider } from '@midnightntwrk/testkit-js';
import { Contract, ledger, type ProvableCircuits } from '../managed/portkey/contract/index.js';
import {
  deriveIssuerCommitment,
  deriveStudentCommitment,
  findMembershipPath,
  portkeyWitnesses,
  type IssuerState,
  type PortkeyPrivateState,
} from './credential-witnesses.ts';
import { createLocalProviders, readLocalContractState } from './local-network.ts';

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

function createIdentityProviders(wallet: MidnightWalletProvider, config: LocalTestConfiguration) {
  const proofOrigin = new URL(config.proofServer);
  if (proofOrigin.origin !== config.proofServer || proofOrigin.protocol !== 'http:' ||
      proofOrigin.hostname !== '127.0.0.1' || config.networkId !== 'undeployed') {
    throw new Error('Portkey witnesses require a trusted loopback proof server on the local devnet');
  }
  return createLocalProviders<CircuitId, PortkeyPrivateState>(wallet, config, artifacts);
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
  const issuerCommitment = deriveIssuerCommitment(state.secret);
  return {
    indexer: providers.publicDataProvider,
    dispose: () => providers.publicDataProvider.dispose(),
    authorizes(commitment: Uint8Array) {
      return commitment.length === issuerCommitment.length && timingSafeEqual(commitment, issuerCommitment);
    },
    async deploy() {
      const result = await deployContract(providers, {
        compiledContract: compiledPortkey, privateStateId, initialPrivateState: state,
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
      const { txId } = await submitCallTxAsync(providers, registerOptions(address, commitment));
      return txId;
    },
    async registerEvent(address: ContractAddress, eventId: bigint) {
      await providers.privateStateProvider.forContract(address).set(privateStateId, state);
      const result = await submitCallTx(providers, {
        compiledContract: compiledPortkey, contractAddress: address, privateStateId,
        circuitId: 'registerEvent', args: [eventId],
      });
      return result.public;
    },
  };
}

export function createPortkeyStudent(wallet: MidnightWalletProvider, config: LocalTestConfiguration, secret: Uint8Array) {
  const studentSecret = copySecret(secret);
  const commitment = deriveStudentCommitment(studentSecret);
  const providers = createIdentityProviders(wallet, config);
  return {
    dispose: () => providers.publicDataProvider.dispose(),
    async claim(address: ContractAddress, eventId: bigint) {
      const ledger = await readPortkeyLedger(providers.publicDataProvider, address);
      const path = findMembershipPath(ledger, commitment);
      const states = providers.privateStateProvider.forContract(address);
      const claimStateId = randomUUID();
      await states.set(claimStateId, { role: 'student', secret: studentSecret, path });
      try {
        const result = await submitCallTx(providers, {
          compiledContract: compiledPortkey, contractAddress: address, privateStateId: claimStateId,
          circuitId: 'claimEvent', args: [eventId],
        });
        return result.public;
      } finally {
        await states.remove(claimStateId);
      }
    },
  };
}
