import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CompactTypeBytes,
  CompactTypeUnsignedInteger,
  CompactTypeVector,
  persistentHash,
} from '../contracts/midnight/node_modules/@midnight-ntwrk/compact-runtime/dist/index.js';
import { encodeUuid } from '../packages/sdk/purchase-permit.ts';
import {
  bytesToLowerHex,
  deriveEventNullifierBytes,
  derivePurchasePermitIdBytes,
  deriveStudentCommitmentBytes,
  deriveStudentCommitmentHex,
  generateStudentSecret,
  locatePurchasePermitHex,
} from '../packages/sdk/student-identity.ts';

const wireFixture = JSON.parse(
  readFileSync(new URL('./purchase-permit-v1.fixture.json', import.meta.url), 'utf8'),
) as {
  nullifier: string;
  permitIdPreimageHex: string;
  authorization: {
    sourceContractAddress: string;
    eventId: string;
    tierId: string;
    buyerPaymentKeyHash: string;
    permitId: string;
  };
};

function padDomain(label: string): Uint8Array {
  const domain = new Uint8Array(32);
  domain.set(new TextEncoder().encode(label));
  return domain;
}

function runtimeStudentCommitment(secret: Uint8Array): Uint8Array {
  return persistentHash(new CompactTypeVector(2, new CompactTypeBytes(32)), [
    padDomain('portkey:student:v1'),
    secret,
  ]);
}

function runtimeEventNullifier(contractAddressHex: string, eventId: string, secret: Uint8Array): Uint8Array {
  const b32 = new CompactTypeBytes(32);
  const u128 = new CompactTypeUnsignedInteger((1n << 128n) - 1n, 16);
  const addressBytes = Uint8Array.from(Buffer.from(contractAddressHex, 'hex'));
  const eventInt = encodeUuid(eventId, 'Event ID');
  const nullifierType = {
    alignment: () => [...b32.alignment(), ...b32.alignment(), ...u128.alignment(), ...b32.alignment()],
    toValue: (v: { domain: Uint8Array; address: Uint8Array; eventId: bigint; secret: Uint8Array }) => [
      ...b32.toValue(v.domain),
      ...b32.toValue(v.address),
      ...u128.toValue(v.eventId),
      ...b32.toValue(v.secret),
    ],
  };
  return persistentHash(nullifierType, {
    domain: padDomain('portkey:nullifier:v1'),
    address: addressBytes,
    eventId: eventInt,
    secret,
  });
}

function runtimePurchasePermitId(
  contractAddressHex: string,
  eventId: string,
  tierId: string,
  buyerPkhHex: string,
  nullifier: Uint8Array,
): Uint8Array {
  const b32 = new CompactTypeBytes(32);
  const b28 = new CompactTypeBytes(28);
  const u128 = new CompactTypeUnsignedInteger((1n << 128n) - 1n, 16);
  const addressBytes = Uint8Array.from(Buffer.from(contractAddressHex, 'hex'));
  const buyer = Uint8Array.from(Buffer.from(buyerPkhHex, 'hex'));
  const permitType = {
    alignment: () => [
      ...b32.alignment(),
      ...b32.alignment(),
      ...u128.alignment(),
      ...u128.alignment(),
      ...b28.alignment(),
      ...b32.alignment(),
    ],
    toValue: (v: {
      domain: Uint8Array;
      address: Uint8Array;
      eventId: bigint;
      tierId: bigint;
      buyer: Uint8Array;
      nullifier: Uint8Array;
    }) => [
      ...b32.toValue(v.domain),
      ...b32.toValue(v.address),
      ...u128.toValue(v.eventId),
      ...u128.toValue(v.tierId),
      ...b28.toValue(v.buyer),
      ...b32.toValue(v.nullifier),
    ],
  };
  return persistentHash(permitType, {
    domain: padDomain('portkey:purchase-permit:v1'),
    address: addressBytes,
    eventId: encodeUuid(eventId, 'Event ID'),
    tierId: encodeUuid(tierId, 'Tier ID'),
    buyer,
    nullifier,
  });
}

test('browser SDK deriveStudentCommitment matches @midnight-ntwrk/compact-runtime across random and boundary secrets', () => {
  const samples = [
    new Uint8Array(32).fill(0x01),
    new Uint8Array(32).fill(0x80),
    new Uint8Array(32).fill(0xff),
    ...Array.from({ length: 32 }, () => generateStudentSecret()),
  ];

  for (const secret of samples) {
    const sdkHex = deriveStudentCommitmentHex(secret);
    const sdkBytes = deriveStudentCommitmentBytes(secret);
    const rtBytes = runtimeStudentCommitment(secret);
    const nodeSha = createHash('sha256').update(padDomain('portkey:student:v1')).update(secret).digest('hex');

    assert.equal(bytesToLowerHex(sdkBytes), bytesToLowerHex(rtBytes));
    assert.equal(sdkHex, nodeSha);
    assert.match(sdkHex, /^[0-9a-f]{64}$/);
  }
});

test('browser SDK event nullifier and permit ID derivation match Compact runtime and fixture vectors', () => {
  const uuids = [
    '00000000-0000-0000-0000-000000000001',
    '0262276f-e738-4d29-80d8-7fb984d7fea0',
    '481f1b08-f664-4507-bba5-35a107a7c6bf',
    'ffffffff-ffff-4fff-bfff-ffffffffffff',
  ];
  const contractAddress = wireFixture.authorization.sourceContractAddress;
  const buyer = wireFixture.authorization.buyerPaymentKeyHash;

  for (const eventId of uuids) {
    for (const tierId of uuids) {
      const secret = new Uint8Array(randomBytes(32));
      const sdkNullifier = deriveEventNullifierBytes(contractAddress, eventId, secret);
      const rtNullifier = runtimeEventNullifier(contractAddress, eventId, secret);
      assert.deepEqual(sdkNullifier, rtNullifier);

      const sdkPermit = derivePurchasePermitIdBytes(
        contractAddress,
        { eventId, tierId, buyerPaymentKeyHash: buyer },
        secret,
      );
      const rtPermit = runtimePurchasePermitId(contractAddress, eventId, tierId, buyer, rtNullifier);
      assert.deepEqual(sdkPermit, rtPermit);
      assert.equal(
        locatePurchasePermitHex(contractAddress, { eventId, tierId, buyerPaymentKeyHash: buyer }, secret),
        bytesToLowerHex(rtPermit),
      );
    }
  }

  // Cross-check exact fixed vector from purchase-permit-v1.fixture.json.
  const fixturePermit = runtimePurchasePermitId(
    wireFixture.authorization.sourceContractAddress,
    wireFixture.authorization.eventId,
    wireFixture.authorization.tierId,
    wireFixture.authorization.buyerPaymentKeyHash,
    Uint8Array.from(Buffer.from(wireFixture.nullifier, 'hex')),
  );
  assert.equal(bytesToLowerHex(fixturePermit), wireFixture.authorization.permitId);
});

test('generateStudentSecret rejects all-zero and short inputs', () => {
  assert.throws(() => generateStudentSecret(() => new Uint8Array(32)), /Could not generate/);
  assert.throws(() => generateStudentSecret(() => new Uint8Array(16)), /32 random bytes/);
});
