import { timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { sampleSigningKey } from '@midnight-ntwrk/compact-runtime';
import { deriveIssuerCommitment } from './credential-witnesses.ts';
import { hash32, indexedFinalizedBlock } from './finality.ts';
import { createLocalIndexer, localNetworkConfig, localNodeRpc, withLocalWallet } from './local-network.ts';
import { createPortkeyIssuer, readConfirmedPortkey } from './portkey.ts';

const exclusive = { flag: 'wx', mode: 0o600, flush: true };
const hex32 = /^[a-f0-9]{64}$/;

export async function runDemo([action, ...extra]: string[], env: NodeJS.ProcessEnv) {
  const secret = env.PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX;
  const address = env.PORTKEY_MIDNIGHT_CONTRACT_ADDRESS;
  const genesis = env.PORTKEY_RELAY_SOURCE_GENESIS_HASH;
  if ((action !== 'deploy-once' && action !== 'verify') || extra.length ||
      !secret || !hex32.test(secret) || !genesis || !hex32.test(genesis) ||
      env.PORTKEY_RELAY_SOURCE_NETWORK !== 'undeployed1') throw new Error();

  const config = localNetworkConfig();
  const indexer = createLocalIndexer(config);
  const bytes = Buffer.from(secret, 'hex');
  try {
    if (await localNodeRpc(config.node, 'system_chain') !== 'undeployed1' ||
        hash32(await localNodeRpc(config.node, 'chain_getBlockHash', [0])) !== genesis) throw new Error();
    if (action === 'verify') {
      if (!address || !hex32.test(address) || address !== env.PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS) throw new Error();
      const { ledger, block } = await readConfirmedPortkey(config.node, indexer, address);
      if (ledger.permitProtocolVersion !== 1n ||
          !timingSafeEqual(deriveIssuerCommitment(bytes), ledger.issuerCommitment)) throw new Error();
      console.log(JSON.stringify({ genesis, address, block, version: 1, issuerMatches: true }));
      return;
    }

    const database = env.DATABASE_PATH;
    if (address || env.PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS || !database || !isAbsolute(database) ||
        ['', '-wal', '-shm'].some(suffix => existsSync(database + suffix))) throw new Error();
    const directory = dirname(database);
    const info = lstatSync(directory);
    const receipt = join(directory, '.env.deployment');
    const maintenance = join(directory, 'maintenance.key');
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) ||
        existsSync(receipt) || existsSync(maintenance)) throw new Error();
    await indexedFinalizedBlock(config.node, indexer);
    await withLocalWallet(async (wallet, network) => {
      const issuer = createPortkeyIssuer(wallet, network, bytes);
      try {
        // This exclusive file also blocks a second deployment after an uncertain submission.
        const authority = sampleSigningKey();
        writeFileSync(maintenance, JSON.stringify(authority), exclusive);
        const tx = await issuer.deploy(authority);
        if (tx.era !== 'v9' || tx.status !== 'SucceedEntirely' || !hex32.test(tx.contractAddress)) throw new Error();
        console.log(JSON.stringify({ genesis, address: tx.contractAddress, txId: tx.txId, height: tx.blockHeight }));
        writeFileSync(receipt, [
          `# undeployed1 ${genesis} tx ${tx.txId} block ${tx.blockHeight} ${tx.blockHash}`,
          `PORTKEY_MIDNIGHT_CONTRACT_ADDRESS=${tx.contractAddress}`,
          `PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS=${tx.contractAddress}`, '',
        ].join('\n'), exclusive);
      } finally {
        await issuer.dispose();
      }
    });
  } finally {
    bytes.fill(0);
    await indexer.dispose();
  }
}

if (process.argv[1] === import.meta.filename) await runDemo(process.argv.slice(2), process.env).catch(() => {
  console.error('Demo deployment or verification failed. Check the source and private configuration. If maintenance.key exists, reconcile the deployment before any retry.');
  process.exitCode = 1;
});
