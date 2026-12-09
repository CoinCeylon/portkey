import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  deriveEventNullifier,
  deriveStudentCommitment,
  encodeEventId,
  findMembershipPath,
  generateCredentialSecret,
} from '../src/credential-witnesses.ts';
import { withLocalWallet } from '../src/local-network.ts';
import { createPortkeyIssuer, createPortkeyStudent, readPortkeyLedger } from '../src/portkey.ts';

test('proves membership and enforces event nullifiers on the local Ledger 9 chain', { timeout: 600_000 }, async (t) => {
  await withLocalWallet(async (wallet, config) => {
    const issuerSecret = generateCredentialSecret();
    const issuer = createPortkeyIssuer(wallet, config, issuerSecret);
    const aliceSecret = generateCredentialSecret();
    const bobSecret = generateCredentialSecret();
    const alice = createPortkeyStudent(wallet, config, aliceSecret);
    const bob = createPortkeyStudent(wallet, config, bobSecret);
    t.after(() => Promise.all([issuer.dispose(), alice.dispose(), bob.dispose()]));

    const eventId = encodeEventId('481f1b08-f664-4507-bba5-35a107a7c6bf');
    const raceEvent = encodeEventId('60a8418b-e10c-401e-a834-13fc6b77e527');
    const aliceCommitment = deriveStudentCommitment(aliceSecret);
    const bobCommitment = deriveStudentCommitment(bobSecret);
    const privateLogMarkers = [issuerSecret, aliceSecret, bobSecret, aliceCommitment, bobCommitment]
      .flatMap((value) => [Buffer.from(value).toString('hex'), Buffer.from(value).toString('base64')]);
    const deployed = await issuer.deploy();
    const address = deployed.contractAddress;

    function record(operation: string, tx: typeof deployed | Awaited<ReturnType<typeof alice.claim>>) {
      assert.equal(tx.era, 'v9');
      assert.equal(tx.status, 'SucceedEntirely');
      assert.ok(tx.txId && tx.txHash && tx.blockHash);
      const line = `${operation} address=${address} txId=${tx.txId} txHash=${tx.txHash} block=${tx.blockHeight} blockHash=${tx.blockHash}`;
      assert.ok(!privateLogMarkers.some((marker) => line.includes(marker)), 'Private credential data in receipt log');
      t.diagnostic(line);
    }

    record('deploy', deployed);
    record('register-alice', await issuer.registerCredential(address, aliceCommitment));
    record('register-bob', await issuer.registerCredential(address, bobCommitment));
    record('register-event', await issuer.registerEvent(address, eventId));
    const configured = await issuer.registerEvent(address, raceEvent);
    record('register-race-event', configured);

    const beforeClaims = await readPortkeyLedger(issuer.indexer, address, {
      type: 'blockHash', blockHash: configured.blockHash,
    });
    for (const commitment of [aliceCommitment, bobCommitment]) {
      const path = findMembershipPath(beforeClaims, commitment);
      privateLogMarkers.push(JSON.stringify(path, (_, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value));
    }

    const claim = await alice.claim(address, eventId);
    record('claim-alice', claim);
    const afterClaim = await readPortkeyLedger(issuer.indexer, address, {
      type: 'blockHash', blockHash: claim.blockHash,
    });
    assert.equal(afterClaim.registeredCredentials.size(), 2n);
    assert.ok(afterClaim.events.member(eventId));
    assert.equal(afterClaim.consumedNullifiers.size(), 1n);
    assert.ok(afterClaim.consumedNullifiers.member(deriveEventNullifier(address, eventId, aliceSecret)));
    await assert.rejects(() => alice.claim(address, eventId), /Event already claimed/);
    assert.equal((await readPortkeyLedger(issuer.indexer, address)).consumedNullifiers.size(), 1n);
    t.diagnostic('Sequential duplicate rejected. Indexer still reports one consumed nullifier.');

    record('claim-bob', await bob.claim(address, eventId));
    const competingClaims = await Promise.allSettled([
      alice.claim(address, raceEvent),
      alice.claim(address, raceEvent),
    ]);
    const successes = competingClaims.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    assert.equal(successes.length, 1);
    record('claim-race-winner', successes[0]);
    const final = await readPortkeyLedger(issuer.indexer, address, {
      type: 'blockHash', blockHash: successes[0].blockHash,
    });
    assert.equal(final.consumedNullifiers.size(), 3n);
    assert.ok(final.consumedNullifiers.member(deriveEventNullifier(address, eventId, bobSecret)));
    assert.ok(final.consumedNullifiers.member(deriveEventNullifier(address, raceEvent, aliceSecret)));
    t.diagnostic('Concurrent attempts produced one confirmed claim. Indexer reports three total nullifiers.');
  });
});
