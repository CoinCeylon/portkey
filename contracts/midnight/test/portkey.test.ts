import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ContractState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress,
  type CircuitResults,
} from '@midnight-ntwrk/compact-runtime';
import { Contract, ledger, type ImpureCircuits } from '../managed/portkey/contract/index.js';
import {
  deriveEventNullifier,
  deriveIssuerCommitment,
  deriveStudentCommitment,
  encodeEventId,
  findMembershipPath,
  generateCredentialSecret,
  portkeyWitnesses,
  type IssuerState,
  type PortkeyPrivateState,
  type StudentState,
} from '../src/credential-witnesses.ts';

const event = encodeEventId('481f1b08-f664-4507-bba5-35a107a7c6bf');
const otherEvent = encodeEventId('60a8418b-e10c-401e-a834-13fc6b77e527');
const wallet = '0'.repeat(64);

async function fixture() {
  const issuer: IssuerState = { role: 'issuer', secret: generateCredentialSecret() };
  const impostor: IssuerState = { role: 'issuer', secret: generateCredentialSecret() };
  const contract = new Contract<PortkeyPrivateState>(portkeyWitnesses);
  const address = sampleContractAddress();
  const created = await contract.initialState(createConstructorContext<PortkeyPrivateState>(issuer, wallet));
  let current = created.currentContractState.data;

  function context(circuitId: keyof ImpureCircuits<PortkeyPrivateState>, privateState: PortkeyPrivateState, payer = wallet) {
    return createCircuitContext({ circuitId, contractAddress: address, coinPublicKeyOrZswapState: payer,
      contractState: current, privateState });
  }
  async function apply(call: Promise<CircuitResults<PortkeyPrivateState, []>>) {
    const result = await call;
    current = result.context.callContext.currentQueryContext.state;
    return result;
  }
  function publicStateBytes() {
    const snapshot = new ContractState();
    snapshot.data = current;
    return Buffer.from(snapshot.serialize());
  }

  return {
    address, contract, context, issuer, impostor, publicStateBytes,
    state: () => ledger(current),
    register: (commitment: Uint8Array, identity = issuer) =>
      apply(contract.impureCircuits.registerCredential(context('registerCredential', identity), commitment)),
    configure: (id: bigint, identity = issuer) =>
      apply(contract.impureCircuits.registerEvent(context('registerEvent', identity), id)),
    claim: (identity: StudentState, id = event, payer = wallet) =>
      apply(contract.impureCircuits.claimEvent(context('claimEvent', identity, payer), id)),
    student(secret: Uint8Array): StudentState {
      return { role: 'student', secret, path: findMembershipPath(ledger(current), deriveStudentCommitment(secret)) };
    },
  };
}

async function registeredStudents() {
  const chain = await fixture();
  const alice = generateCredentialSecret();
  const bob = generateCredentialSecret();
  await chain.register(deriveStudentCommitment(alice));
  await chain.register(deriveStudentCommitment(bob));
  await chain.configure(event);
  return { chain, alice: chain.student(alice), bob: chain.student(bob) };
}

test('authorized issuer can append a commitment and retrieve its depth-10 path', async () => {
  const chain = await fixture();
  const secret = generateCredentialSecret();
  const commitment = deriveStudentCommitment(secret);
  await chain.register(commitment);
  assert.ok(chain.state().registeredCredentials.member(commitment));
  assert.equal(chain.state().credentials.firstFree(), 1n);
  assert.equal(chain.student(secret).path.path.length, 10);
});

test('an issuer with the wrong secret cannot register a credential', async () => {
  const chain = await fixture();
  assert.deepEqual(chain.state().issuerCommitment, deriveIssuerCommitment(chain.issuer.secret));
  assert.notDeepEqual(chain.state().issuerCommitment, deriveIssuerCommitment(chain.impostor.secret));
  await assert.rejects(chain.register(deriveStudentCommitment(generateCredentialSecret()), chain.impostor), /Unauthorized issuer/);
  assert.equal(chain.state().credentials.firstFree(), 0n);
});

test('the issuer cannot register the same commitment twice', async () => {
  const chain = await fixture();
  const commitment = deriveStudentCommitment(generateCredentialSecret());
  await chain.register(commitment);
  await assert.rejects(chain.register(commitment), /Credential already registered/);
  assert.equal(chain.state().credentials.firstFree(), 1n);
});

test('the depth-10 tree accepts 1,024 leaves and rejects the next unique commitment', async () => {
  const chain = await fixture();
  for (let index = 0; index <= 1024; index++) {
    const leaf = Buffer.alloc(32);
    leaf.writeUInt32BE(index + 1);
    if (index === 1024) await assert.rejects(chain.register(leaf), /Credential tree is full/);
    else await chain.register(leaf);
  }
  assert.equal(chain.state().registeredCredentials.size(), 1024n);
  assert.ok(chain.state().credentials.isFull());
});

test('an issuer with the wrong secret cannot configure an event', async () => {
  const chain = await fixture();
  await assert.rejects(chain.configure(event, chain.impostor), /Unauthorized issuer/);
  assert.equal(chain.state().events.size(), 0n);
});

test('event IDs have one canonical encoding and can be configured once', async () => {
  const chain = await fixture();
  assert.throws(() => encodeEventId('481F1B08-f664-4507-bba5-35a107a7c6bf'), /canonical lowercase UUID/);
  assert.throws(() => encodeEventId('00000000-0000-0000-0000-000000000000'), /nil/);
  await assert.rejects(chain.configure(0n), /Invalid event ID/);
  await chain.configure(event);
  await assert.rejects(chain.configure(event), /Event already registered/);
  assert.ok(chain.state().events.member(event));
});

test('valid membership permits the first claim and inserts the expected nullifier', async () => {
  const { chain, alice } = await registeredStudents();
  await chain.claim(alice);
  assert.ok(chain.state().consumedNullifiers.member(deriveEventNullifier(chain.address, event, alice.secret)));
  assert.equal(chain.state().consumedNullifiers.size(), 1n);
});

test('an unregistered student cannot use a valid path from a different tree', async () => {
  const { chain } = await registeredStudents();
  const unregistered = generateCredentialSecret();
  assert.throws(() => chain.student(unregistered), /not registered/);
  const foreign = await fixture();
  await foreign.register(deriveStudentCommitment(unregistered));
  await assert.rejects(chain.claim(foreign.student(unregistered)), /Invalid credential root/);
});

test('a private path does not authenticate an incorrect secret', async () => {
  const { chain, alice } = await registeredStudents();
  await assert.rejects(chain.claim({ ...alice, secret: generateCredentialSecret() }), /Path leaf does not match/);
});

test('a genuine path for a different registered student is rejected', async () => {
  const { chain, alice, bob } = await registeredStudents();
  await assert.rejects(chain.claim({ ...alice, path: bob.path }), /Path leaf does not match/);
});

test('an altered Merkle path fails the authoritative root check', async () => {
  const { chain, alice } = await registeredStudents();
  const path = structuredClone(alice.path);
  path.path[0] = { ...path.path[0], goes_left: !path.path[0].goes_left };
  await assert.rejects(chain.claim({ ...alice, path }), /Invalid credential root/);
});

test('claims for unknown event IDs are rejected', async () => {
  const { chain, alice } = await registeredStudents();
  await assert.rejects(chain.claim(alice, otherEvent), /Unknown event/);
});

test('a consumed nullifier rejects another claim', async () => {
  const { chain, alice } = await registeredStudents();
  await chain.claim(alice);
  await assert.rejects(chain.claim(alice), /Event already claimed/);
  assert.equal(chain.state().consumedNullifiers.size(), 1n);
});

test('another wallet cannot evade the nullifier and the circuit accepts no tier override', async () => {
  const { chain, alice } = await registeredStudents();
  await chain.claim(alice);
  const otherWallet = '01'.padStart(64, '0');
  await assert.rejects(chain.claim(alice, event, otherWallet), /Event already claimed/);
  await assert.rejects(async () => Reflect.apply(chain.contract.impureCircuits.claimEvent, undefined, [
    chain.context('claimEvent', alice, otherWallet), event, 2n,
  ]), /arguments/);
  assert.equal(chain.state().consumedNullifiers.size(), 1n);
});

test('one credential can claim different events and its nullifier is deployment-specific', async () => {
  const { chain, alice } = await registeredStudents();
  await chain.configure(otherEvent);
  await chain.claim(alice);
  await chain.claim(alice, otherEvent);
  const first = deriveEventNullifier(chain.address, event, alice.secret);
  const next = deriveEventNullifier(chain.address, otherEvent, alice.secret);
  const anotherDeployment = deriveEventNullifier(sampleContractAddress(), event, alice.secret);
  assert.ok(!Buffer.from(first).equals(next) && !Buffer.from(first).equals(anotherDeployment));
  assert.ok(chain.state().consumedNullifiers.member(first));
  assert.ok(chain.state().consumedNullifiers.member(next));
});

test('different registered students can claim the same event', async () => {
  const { chain, alice, bob } = await registeredStudents();
  await chain.claim(alice);
  await chain.claim(bob);
  assert.equal(chain.state().consumedNullifiers.size(), 2n);
});

test('claim public state and transcript carry no private secret, selected leaf or path', async () => {
  const { chain, alice } = await registeredStudents();
  const before = chain.state();
  const result = await chain.claim(alice);
  const after = chain.state();
  const stateBytes = chain.publicStateBytes();
  const trace = result.context.callProofDataTrace[0];
  const transcript = JSON.stringify(trace.publicTranscript, (_, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value);
  const siblingValues = alice.path.path.map(({ sibling }) => sibling.field.toString());
  assert.ok(!stateBytes.includes(Buffer.from(alice.secret)) &&
    !stateBytes.includes(Buffer.from(chain.issuer.secret)), 'private secret in public ledger');
  assert.ok(!transcript.includes(Buffer.from(alice.secret).toString('hex')), 'student secret in public transcript');
  assert.ok(!transcript.includes(Buffer.from(alice.path.leaf).toString('hex')), 'selected leaf in public transcript');
  assert.ok(siblingValues.some((value) => !transcript.includes(value)), 'complete membership path in public transcript');
  assert.deepEqual(after.credentials.root(), before.credentials.root());
  assert.equal(after.events.size(), before.events.size());
  assert.equal(after.registeredCredentials.size(), before.registeredCredentials.size());
  assert.equal(after.consumedNullifiers.size(), before.consumedNullifiers.size() + 1n);
});

test('a rejected claim leaves the valid nullifier unconsumed', async () => {
  const { chain, alice, bob } = await registeredStudents();
  const nullifier = deriveEventNullifier(chain.address, event, alice.secret);
  await assert.rejects(chain.claim({ ...alice, path: bob.path }), /Path leaf does not match/);
  assert.ok(!chain.state().consumedNullifiers.member(nullifier));
  await chain.claim(alice);
  assert.ok(chain.state().consumedNullifiers.member(nullifier));
});

test('a credential path from a previous root must be refreshed after registration', async () => {
  const { chain, alice } = await registeredStudents();
  await chain.register(deriveStudentCommitment(generateCredentialSecret()));
  await assert.rejects(chain.claim(alice), /Invalid credential root/);
  await chain.claim(chain.student(alice.secret));
  assert.equal(chain.state().consumedNullifiers.size(), 1n);
});
