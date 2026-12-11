import type { ContractAddress } from '@midnight-ntwrk/compact-runtime';
import { localNodeRpc, openLocalWallet } from './local-network.ts';
import { hash32 } from './finality.ts';
import { createPortkeyIssuer, readConfirmedPortkey } from './portkey.ts';

export { readConfirmedPortkey };

export async function openMidnightIssuer(address: ContractAddress, secret: Uint8Array) {
  if (!/^[a-f0-9]{64}$/.test(address)) throw new Error('Invalid Portkey contract address');
  const { wallet, config } = await openLocalWallet();
  const issuer = createPortkeyIssuer(wallet, config, secret);
  async function close() {
    try {
      await issuer.dispose();
    } finally {
      await wallet.stop();
    }
  }

  try {
    const genesis = hash32(await localNodeRpc(config.node, 'chain_getBlockHash', [0]));
    async function read() {
      const state = await readConfirmedPortkey(config.node, issuer.indexer, address);
      if (!issuer.authorizes(state.ledger.issuerCommitment)) {
        throw new Error('Configured Portkey issuer does not match the deployed contract');
      }
      return state;
    }
    await read();
    return {
      deployment: `undeployed1:${genesis}:${address}`,
      async inspect(commitment: string) {
        const leaf = Buffer.from(hash32(commitment), 'hex');
        const { ledger, block } = await read();
        return { registered: ledger.registeredCredentials.member(leaf), full: ledger.credentials.isFull(), block };
      },
      submit: (commitment: string) => issuer.submitCredential(address, Buffer.from(hash32(commitment), 'hex')),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
