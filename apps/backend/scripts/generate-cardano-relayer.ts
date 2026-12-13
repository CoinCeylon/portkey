// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { MeshWallet, deserializeAddress } from '@meshsdk/core';
import { CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript } from '../src/cardano/config.ts';

async function main() {
  const brewed = MeshWallet.brew(false);
  const words = Array.isArray(brewed) ? brewed : brewed.trim().split(/\s+/);
  const wallet = new MeshWallet({
    networkId: 0,
    key: {
      type: 'mnemonic',
      words,
    },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  if (!address.startsWith('addr_test1')) {
    throw new Error(`Expected Preprod addr_test1 address, got ${address}`);
  }
  const relayerPkh = deserializeAddress(address).pubKeyHash.toLowerCase();
  const { policyId, scriptAddress } = derivePortkeyScript(relayerPkh, CARDANO_PREPROD_GENESIS_HASH);

  console.log('\n=== Portkey Cardano Preprod Relayer Credentials ===');
  console.log('Fund this Preprod address with test ADA (>= 15 tADA recommended, keep >= 5 tADA collateral UTxO):');
  console.log(`  Relayer Address : ${address}`);
  console.log(`  Faucet URL      : https://docs.cardano.org/cardano-testnets/tools/faucet/`);
  console.log(`  Derived Policy  : ${policyId}`);
  console.log(`  Script Address  : ${scriptAddress}`);
  console.log('\nPaste these lines into apps/backend/.env (never commit .env to Git):\n');
  console.log(`BLOCKFROST_PROJECT_ID=preprod_your_project_id_here`);
  console.log(`CARDANO_RELAYER_MNEMONIC="${words.join(' ')}"`);
  console.log(`CARDANO_RELAYER_PKH=${relayerPkh}`);
  console.log(`PORTKEY_RELAY_DESTINATION_GENESIS_HASH=${CARDANO_PREPROD_GENESIS_HASH}`);
  console.log(`PORTKEY_RELAY_DESTINATION_POLICY_ID=${policyId}`);
  console.log(`CARDANO_SCRIPT_ADDRESS=${scriptAddress}`);
  console.log(`CARDANO_EXPLORER_BASE_URL=https://preprod.cexplorer.io`);
  console.log(`CARDANO_REFERENCE_LKR_PER_ADA=200\n`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Failed to brew Cardano Preprod relayer wallet');
  process.exitCode = 1;
});
