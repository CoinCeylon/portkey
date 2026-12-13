import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync, randomBytes, webcrypto } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { hash32 } from '../../../../contracts/midnight/src/finality.ts';
import { createLocalIndexer, localNetworkConfig, localNodeRpc, withLocalWallet } from '../../../../contracts/midnight/src/local-network.ts';
import { createPortkeyIssuer, readConfirmedPortkey } from '../../../../contracts/midnight/src/portkey.ts';
import { createLocalRelayPermitReader } from '../../../../contracts/midnight/src/relay-reader.ts';
import { encodeEventId, encodeTierId } from '../../../../contracts/midnight/src/credential-witnesses.ts';
import type { SignedPurchaseAuthorizationV1 } from '../../../../packages/shared-types/purchase-permit.ts';
import type { CardanoWalletChallenge } from '../../../../packages/shared-types/wallet-signature.ts';
import { CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript } from '../../src/cardano/config.ts';
import { createPurchaseRelay } from '../../src/purchase-relay.ts';
import { purchaseDeployment } from '../../src/purchase-route.ts';
import { relayVerificationKey } from '../../src/purchase-relay-key.ts';
import { purchaseFixture } from '../support/purchase-fixture.ts';
import { canonicalMessage } from '../support/relay-fixture.ts';
import { syntheticWallet } from '../support/wallet-proof-fixture.ts';

const exec = promisify(execFile);
const operator = fileURLToPath(new URL('../../scripts/register-event.ts', import.meta.url));
const relayCli = fileURLToPath(new URL('../../scripts/purchase-relay.ts', import.meta.url));
const student = fileURLToPath(new URL('../../scripts/credential-client.ts', import.meta.url));
const sourceNetwork = 'undeployed1' as const;

async function invoke<T>(file: string, args: string[], env: NodeJS.ProcessEnv) {
  try {
    const { stdout } = await exec(process.execPath, [file, ...args], { env, timeout: 360_000 });
    return JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as T;
  } catch {
    throw new Error(`Isolated operator or student process failed (${args[0]})`);
  }
}

test('owner registration, private student claim, wallet consent and purchase recovery on live Ledger 9',
  { timeout: 720_000 }, async (t) => {
    assert.ok(process.env.PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED, 'Configure the public dev-wallet fixture');
    const directory = await mkdtemp(join(tmpdir(), 'portkey-b53-devnet-'));
    const issuerSecret = randomBytes(32);
    t.after(async () => { issuerSecret.fill(0); await rm(directory, { recursive: true, force: true }); });
    const secretFile = join(directory, 'student.secret');
    const dbPath = join(directory, 'purchases.sqlite');
    const config = localNetworkConfig();
    const childEnv = {
      PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED: process.env.PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED,
      PORTKEY_MIDNIGHT_NODE_PORT: process.env.PORTKEY_MIDNIGHT_NODE_PORT,
      PORTKEY_MIDNIGHT_INDEXER_PORT: process.env.PORTKEY_MIDNIGHT_INDEXER_PORT,
      MIDNIGHT_PROOF_SERVER_URL: config.proofServer,
      PORTKEY_STUDENT_PROOF_SERVER_URL: process.env.PORTKEY_STUDENT_PROOF_SERVER_URL ?? 'http://127.0.0.1:16300',
    };
    const { commitment } = await invoke<{ commitment: string }>(student, ['generate', secretFile], {});
    const sourceGenesisHash = await localNodeRpc(config.node, 'chain_getBlockHash', [0]).then(hash32);
    const sourceContractAddress = await withLocalWallet(async (wallet, walletConfig) => {
      const issuer = createPortkeyIssuer(wallet, walletConfig, issuerSecret);
      try {
        const deployed = await issuer.deploy();
        const issued = await issuer.registerCredential(deployed.contractAddress, Buffer.from(commitment, 'hex'));
        assert.equal(issued.status, 'SucceedEntirely');
        t.diagnostic(JSON.stringify({
          deployment: { address: deployed.contractAddress, transactionId: deployed.txId, block: deployed.blockHeight },
          credential: { transactionId: issued.txId, block: issued.blockHeight },
        }));
        return deployed.contractAddress;
      } finally {
        await issuer.dispose();
      }
    });
    const source = { sourceNetwork, sourceGenesisHash, sourceContractAddress };
    // Derive a Preprod-shaped route for the isolated relay. No Cardano provider or submission is used.
    const relayerPkh = randomBytes(28).toString('hex');
    const script = derivePortkeyScript(relayerPkh, CARDANO_PREPROD_GENESIS_HASH);
    const route = { sourceGenesisHash, sourceContractAddress, destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH,
      destinationPolicyId: script.policyId };
    const authKey = randomBytes(32);
    const signingKey = generateKeyPairSync('ed25519').privateKey;
    const keyFile = join(directory, 'relay.pem');
    await writeFile(keyFile, signingKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
    const deployment = purchaseDeployment(source);
    const managedEnv = {
      BLOCKFROST_PROJECT_ID: 'preprod' + 'a'.repeat(32),
      CARDANO_RELAYER_PKH: relayerPkh, CARDANO_SCRIPT_ADDRESS: script.scriptAddress,
      DATABASE_PATH: dbPath, PORTKEY_RELAY_SOURCE_NETWORK: sourceNetwork,
      PORTKEY_RELAY_SOURCE_GENESIS_HASH: sourceGenesisHash, PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: sourceContractAddress,
      PORTKEY_RELAY_DESTINATION_GENESIS_HASH: route.destinationGenesisHash,
      PORTKEY_RELAY_DESTINATION_POLICY_ID: route.destinationPolicyId,
      PORTKEY_RELAY_SIGNING_KEY_FILE: keyFile, PORTKEY_PURCHASE_VERIFICATION_KEY: relayVerificationKey(signingKey),
    };
    const fixtureOptions: Parameters<typeof purchaseFixture>[0] = {
      authKey, path: dbPath,
      studentEligibility: { deployment, domains: ['students.example.test'], emailKey: randomBytes(32) },
      purchases: (db) => ({
        source,
        relay: createPurchaseRelay({ db, route, signingKey, ttlMs: 900_000, readFinalizedPermit: createLocalRelayPermitReader(source) }),
      }),
    };
    const app = await purchaseFixture(fixtureOptions);
    const wallet = syntheticWallet('Ledger 9 B7.1b buyer');
    const buyerKeyHash = wallet.paymentKeyHash;
    let proofRequest;
    try {
      const owner = await app.signIn('owner@example.test');
      const buyer = await app.signIn('buyer@example.test');
      const event = await app.createEvent(owner, 'Synthetic B5.3 Ledger 9 integration');
      const [studentTier, generalTier] = event.tiers;
      const path = `/events/${event.id}`;
      const purchasePath = `${path}/tiers/${studentTier.id}/purchase-authorizations`;
      const readinessPath = `${path}/tiers/${studentTier.id}/purchase-readiness`;
      assert.equal((await app.request('PATCH', path, owner, { visibility: 'listed' })).status, 200);
      assert.equal((await app.request<{ purchaseReady: boolean }>('GET', readinessPath, buyer)).data.purchaseReady, false);
      assert.equal((await app.request('POST', `${path}/chain-registration`, owner, {})).status, 202);
      type Registration = { state: string; finalizedBlock: { height: number; hash: string }; steps: { txId: string }[] };
      const registration = await invoke<Registration>(operator, [event.id], {
        ...childEnv, ...managedEnv, PORTKEY_EVENT_ISSUER_SECRET_HEX: issuerSecret.toString('hex'),
      });
      assert.equal(registration.state, 'registered');
      assert.equal(app.db.prepare('SELECT verification_key FROM purchase_relay_events WHERE event_id = ?')
        .get(event.id)?.verification_key, managedEnv.PORTKEY_PURCHASE_VERIFICATION_KEY);
      assert.equal(app.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n, 0);
      assert.equal(registration.steps.length, 3);
      assert.ok(registration.steps.every((step) => step.txId));
      const reader = createLocalIndexer(config);
      try {
        const { ledger, block } = await readConfirmedPortkey(config.node, reader, sourceContractAddress);
        assert.ok(block.height >= registration.finalizedBlock.height);
        const eventId = encodeEventId(event.id);
        assert.ok(ledger.events.member(eventId));
        assert.equal(ledger.ticketTiers.lookup({ eventId, tierId: encodeTierId(studentTier.id) }), true);
        assert.equal(ledger.ticketTiers.lookup({ eventId, tierId: encodeTierId(generalTier.id) }), false);
      } finally { await reader.dispose(); }
      t.diagnostic(JSON.stringify({ event: event.id, tiers: event.tiers, registration }));
      assert.equal((await app.request<{ purchaseReady: boolean }>('GET', readinessPath, buyer)).data.purchaseReady, true);
      const claim = await invoke<{ permitId: string; txId: string; blockHeight: number }>(
        student, ['claim-managed', secretFile, sourceContractAddress, event.id, studentTier.id, buyerKeyHash],
        { ...childEnv, PORTKEY_RELAY_SOURCE_NETWORK: sourceNetwork, PORTKEY_RELAY_SOURCE_GENESIS_HASH: sourceGenesisHash,
          PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: sourceContractAddress, PORTKEY_STUDENT_CREDENTIAL_DEPLOYMENT: deployment },
      );
      const until = Date.now() + 60_000;
      let challenge;
      while (Date.now() < until) {
        const response = await app.request<CardanoWalletChallenge>(
          'POST', `${purchasePath}/challenge`, buyer, { permitId: claim.permitId, addressHex: wallet.addressHex },
        );
        if (response.status === 200) { challenge = response.data; break; }
        assert.equal(response.status, 202);
        await delay(5_000);
      }
      assert.ok(challenge);
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM purchase_relay_authorizations').get()?.n, 0);
      const body = { permitId: claim.permitId, ...wallet.signChallenge(challenge) };
      const response = await app.request<SignedPurchaseAuthorizationV1 & { state: string }>('POST', purchasePath, buyer, body);
      assert.equal(response.status, 200);
      const signed = response.data;
      assert.equal(signed.state, 'authorized');
      assert.equal(signed.authorization.eventId, event.id);
      assert.equal(signed.authorization.tierId, studentTier.id);
      assert.equal(signed.authorization.buyerPaymentKeyHash, buyerKeyHash);
      assert.equal(signed.authorization.quantity, 1);
      const bytes = canonicalMessage(signed);
      assert.equal(bytes.byteLength, 258);
      const key = await webcrypto.subtle.importKey('raw', Uint8Array.from(Buffer.from(signed.verificationKey, 'hex')),
        'Ed25519', false, ['verify']);
      assert.ok(await webcrypto.subtle.verify(
        'Ed25519', key, Uint8Array.from(Buffer.from(signed.signature, 'hex')), Uint8Array.from(bytes),
      ));
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM purchase_relay_authorizations').get()?.n, 1);
      const replay = await app.request('POST', purchasePath, buyer, body);
      assert.equal(replay.status, 409);
      assert.equal(replay.data.error?.code, 'WALLET_CHALLENGE_REPLAYED');
      const recoveredByOperator = await invoke<SignedPurchaseAuthorizationV1>(relayCli, ['authorize', claim.permitId], {
        ...managedEnv, PORTKEY_MIDNIGHT_NODE_PORT: childEnv.PORTKEY_MIDNIGHT_NODE_PORT,
        PORTKEY_MIDNIGHT_INDEXER_PORT: childEnv.PORTKEY_MIDNIGHT_INDEXER_PORT,
      });
      const { state, ...envelope } = signed;
      assert.equal(state, 'authorized');
      assert.deepEqual(recoveredByOperator, envelope);
      proofRequest = { buyer, path: `${purchasePath}/${claim.permitId}`, signed };
      t.diagnostic(JSON.stringify({ claim, finalizedBlock: signed.finalizedBlock, signatureVerified: true }));
    } finally { await app.close(); }
    const reopened = await purchaseFixture(fixtureOptions);
    try {
      const recovered = await reopened.request('GET', proofRequest.path, proofRequest.buyer);
      assert.equal(recovered.status, 200);
      assert.deepEqual(recovered.data, proofRequest.signed);
    } finally { await reopened.close(); }
  });
