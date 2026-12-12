import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { deriveStudentCommitment, generateCredentialSecret } from '../../../contracts/midnight/src/credential-witnesses.ts';
import { hash32 } from '../../../contracts/midnight/src/finality.ts';
import { createLocalIndexer, localNetworkConfig, localNodeRpc, withLocalWallet } from '../../../contracts/midnight/src/local-network.ts';
import {
  createPortkeyStudent, locatePurchasePermit, PurchaseAlreadyClaimedError, PurchasePermitSubmissionError,
  readFinalizedPurchasePermit,
} from '../../../contracts/midnight/src/portkey.ts';
import { loadPurchaseApiConfig } from '../src/purchase-relay-config.ts';
import { purchaseDeployment, usesFixtureBuyer } from '../src/purchase-route.ts';

function studentSecret(path: string): Buffer {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(file);
    if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size !== 32) {
      throw new Error('Expected a private 32-byte student file');
    }
    return readFileSync(file);
  } finally {
    closeSync(file);
  }
}

async function main() {
  const [command, path, address, eventId, tierId, buyerPaymentKeyHash, ...extra] = process.argv.slice(2);
  if (command === 'generate' && path && !address) {
    const secret = generateCredentialSecret();
    try {
      writeFileSync(path, secret, { flag: 'wx', mode: 0o600 });
      console.log(JSON.stringify({ commitment: Buffer.from(deriveStudentCommitment(secret)).toString('hex') }));
    } finally {
      secret.fill(0);
    }
    return;
  }
  if ((command !== 'claim' && command !== 'claim-managed' && command !== 'locate') || !path || !address ||
      !eventId || !tierId || !buyerPaymentKeyHash || extra.length) {
    throw new Error('Invalid command arguments');
  }

  const request = { eventId, tierId, buyerPaymentKeyHash };
  const config = localNetworkConfig();
  if (command === 'claim-managed') {
    const { source } = loadPurchaseApiConfig(process.env);
    if (!source || source.sourceContractAddress !== address || usesFixtureBuyer(buyerPaymentKeyHash) ||
        purchaseDeployment(source) !== process.env.PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT) {
      throw new Error('Use the confirmed credential deployment, registered source and buyer wallet key hash');
    }
    const [genesis, network] = await Promise.all([
      localNodeRpc(config.node, 'chain_getBlockHash', [0]).then(hash32),
      localNodeRpc(config.node, 'system_chain'),
    ]);
    if (genesis !== source.sourceGenesisHash || network !== source.sourceNetwork) throw new Error('Unexpected Midnight source');
  }
  const secret = studentSecret(path);
  try {
    const permitId = locatePurchasePermit(address, request, secret);
    const sourceGenesisHash = hash32(await localNodeRpc(config.node, 'chain_getBlockHash', [0]));
    const locator = { sourceGenesisHash, sourceContractAddress: address, permitId };
    if (command === 'locate') {
      const indexer = createLocalIndexer(config);
      try {
        const { block, permit } = await readFinalizedPurchasePermit(config.node, indexer, locator);
        console.log(JSON.stringify({ ...locator, block, permit: permit ?? null }));
      } finally {
        await indexer.dispose();
      }
      return;
    }
    const endpoint = process.env.PORTKEY_STUDENT_PROOF_SERVER_URL;
    if (!endpoint || localNetworkConfig(endpoint).proofServer === config.proofServer) {
      throw new Error('Set a distinct trusted student proof server');
    }
    await withLocalWallet(async (wallet, studentConfig) => {
      const student = createPortkeyStudent(wallet, studentConfig, secret);
      try {
        const { era, status, txId, txHash, blockHeight, blockHash } = await student.claim(address, request);
        console.log(JSON.stringify({ ...locator, era, status, txId, txHash, blockHeight, blockHash }));
      } finally {
        await student.dispose();
      }
    }, endpoint);
  } finally {
    secret.fill(0);
  }
}

main().catch((error: unknown) => {
  if (error instanceof PurchasePermitSubmissionError) {
    const tx = error.txId ? ` Transaction ID ${error.txId}.` : '';
    console.error(`${error.message} Permit ID ${error.permitId}.${tx}`);
  }
  else if (error instanceof PurchaseAlreadyClaimedError) console.error(error.message);
  else console.error('Student command failed. Check arguments, private file permissions, the dedicated proof server and local chain.');
  process.exitCode = 1;
});
