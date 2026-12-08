import { fileURLToPath } from 'node:url';
import type { ContractAddress } from '@midnight-ntwrk/compact-runtime';
import { deployContract, submitCallTx, type Ledger9ContractProviders } from '@midnightntwrk/midnight-js/contracts';
import { CompiledContract } from '@midnightntwrk/midnight-js/protocol/v9';
import { Contract } from '../managed/counter/contract/index.js';

export const counterArtifacts = fileURLToPath(new URL('../managed/counter', import.meta.url));

const compiledCounter = CompiledContract.make('PortkeyCounter', Contract<undefined>).pipe(
  CompiledContract.withVacantWitnesses,
  CompiledContract.withCompiledFileAssets(counterArtifacts),
);

export function deployCounter(providers: Ledger9ContractProviders<Contract<undefined>>) {
  return deployContract(providers, { compiledContract: compiledCounter });
}

export function incrementCounter(
  providers: Ledger9ContractProviders<Contract<undefined>>,
  contractAddress: ContractAddress,
) {
  return submitCallTx(providers, { compiledContract: compiledCounter, contractAddress, circuitId: 'increment' });
}
