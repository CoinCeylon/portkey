import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { deriveStudentCommitment, encodeEventId, generateCredentialSecret } from '../../../contracts/midnight/src/credential-witnesses.ts';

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
  const [command, path, address, eventUuid, ...extra] = process.argv.slice(2);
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
  if (command !== 'claim' || !path || !address || !/^[a-f0-9]{64}$/.test(address) || !eventUuid || extra.length) {
    throw new Error('Invalid command arguments');
  }

  const [{ localNetworkConfig, withLocalWallet }, { createPortkeyStudent }] = await Promise.all([
    import('../../../contracts/midnight/src/local-network.ts'),
    import('../../../contracts/midnight/src/portkey.ts'),
  ]);
  const eventId = encodeEventId(eventUuid);
  const endpoint = process.env.PORTKEY_STUDENT_PROOF_SERVER_URL;
  if (!endpoint || localNetworkConfig(endpoint).proofServer === localNetworkConfig().proofServer) {
    throw new Error('Set a distinct trusted student proof server');
  }
  await withLocalWallet(async (wallet, config) => {
    const secret = studentSecret(path);
    const student = createPortkeyStudent(wallet, config, secret);
    secret.fill(0);
    try {
      const { era, status, txId, txHash, blockHeight, blockHash } = await student.claim(address, eventId);
      console.log(JSON.stringify({ era, status, txId, txHash, blockHeight, blockHash }));
    } finally {
      await student.dispose();
    }
  }, endpoint);
}

main().catch(() => {
  console.error('Student command failed. Check arguments, private file permissions, the dedicated proof server and local chain.');
  process.exitCode = 1;
});
