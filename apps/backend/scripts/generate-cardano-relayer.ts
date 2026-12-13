// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { MeshWallet } from '@meshsdk/core';
import { CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript } from '../src/cardano/config.ts';
import { createRelayerWallet } from '../src/cardano/relayer.ts';

export async function provisionRelayer(dir: string, brew = () => MeshWallet.brew(false),
  restore: (words: string[]) => Promise<{ address: string; pkh: string }> = createRelayerWallet) {
  const candidate = join(dir, '.env.candidate');
  const wallet = join(dir, '.env.cardano');
  const route = join(dir, '.env.route');
  const db = join(dir, 'portkey.sqlite');
  const folder = lstatSync(dir);
  const file = lstatSync(candidate);
  if (!folder.isDirectory() || folder.uid !== process.getuid?.() || (folder.mode & 0o777) !== 0o700 ||
      !file.isFile() || file.uid !== folder.uid || (file.mode & 0o777) !== 0o600 ||
      [wallet, route, db, db + '-wal', db + '-shm'].some(existsSync)) throw new Error();
  const env = parseEnv(readFileSync(candidate, 'utf8')) as NodeJS.ProcessEnv;
  if (env.DATABASE_PATH !== db || env.CARDANO_REDEMPTION_ENABLED !== 'false' ||
      env.PORTKEY_RELAY_DESTINATION_GENESIS_HASH !== CARDANO_PREPROD_GENESIS_HASH ||
      env.CARDANO_RELAYER_MNEMONIC || env.CARDANO_RELAYER_PKH || env.CARDANO_SCRIPT_ADDRESS ||
      env.PORTKEY_RELAY_DESTINATION_POLICY_ID || env.BLOCKFROST_PROJECT_ID || env.DEMETER_API_KEY) throw new Error();

  // Reserve the only wallet file before brewing. Preserve it even if route derivation fails.
  const fd = openSync(wallet, 'wx', 0o600);
  try {
    const brewed = brew();
    const words = Array.isArray(brewed) ? brewed : brewed.trim().split(/\s+/);
    if (words.length !== 24 || !words.every(word => /^[a-z]+$/.test(word))) throw new Error();
    writeFileSync(fd, `CARDANO_RELAYER_MNEMONIC="${words.join(' ')}"\n`);
    fsyncSync(fd);
    const { address, pkh } = await restore(words);
    const { policyId, scriptAddress } = derivePortkeyScript(pkh, CARDANO_PREPROD_GENESIS_HASH);
    writeFileSync(fd, `CARDANO_RELAYER_PKH=${pkh}\n`);
    fsyncSync(fd);
    writeFileSync(route, `PORTKEY_RELAY_DESTINATION_POLICY_ID=${policyId}\nCARDANO_SCRIPT_ADDRESS=${scriptAddress}\n`,
      { flag: 'wx', mode: 0o600, flush: true });
    return { address, pkh, policyId, scriptAddress };
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1] === import.meta.filename) {
  try {
    const [dir, ...extra] = process.argv.slice(2);
    if (!dir || extra.length || dirname(dir) !== resolve(import.meta.dirname, '../data') ||
        realpathSync(dir) !== dir) throw new Error();
    console.log(JSON.stringify(await provisionRelayer(dir)));
  } catch {
    console.error('Expected a new private instance under apps/backend/data. Check the funded demo runbook. Preserve any existing wallet files.');
    process.exitCode = 1;
  }
}
