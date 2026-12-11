import { PURCHASE_PERMIT_VERSION, type PurchaseAuthorizationV1 } from '../shared-types/purchase-permit.ts';

function decodeHex(value: string, length: number, field: string): Uint8Array {
  if (value.length !== length * 2 || !/^[0-9a-f]+$/.test(value)) {
    throw new Error(`${field} must be exactly ${length} bytes of lowercase hex`);
  }
  return Uint8Array.from({ length }, (_, i) => Number.parseInt(value.slice(i * 2, i * 2 + 2), 16));
}

export function decodeBuyerPaymentKeyHash(value: string): Uint8Array {
  return decodeHex(value, 28, 'Cardano buyer payment key hash');
}

export function decodePermitId(value: string): Uint8Array {
  return decodeHex(value, 32, 'Purchase permit ID');
}

export function encodeUuid(uuid: string, field: string): bigint {
  if (uuid.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid)) {
    throw new Error(`${field} must be a canonical lowercase UUID`);
  }
  const id = BigInt(`0x${uuid.replaceAll('-', '')}`);
  if (id === 0n) throw new Error(`${field} cannot be nil`);
  return id;
}

export function decodeUuid(id: bigint): string {
  if (id <= 0n || id >= 1n << 128n) throw new Error('Expected a non-nil Uint<128> UUID');
  const hex = id.toString(16).padStart(32, '0');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function uuidBytes(uuid: string, field: string): Uint8Array {
  return decodeHex(encodeUuid(uuid, field).toString(16).padStart(32, '0'), 16, field);
}

/** Bytes to be signed by the future trusted relay, in wire order. */
export function encodePurchaseAuthorization(authorization: PurchaseAuthorizationV1): Uint8Array {
  if (authorization.protocolVersion !== PURCHASE_PERMIT_VERSION || authorization.quantity !== 1) {
    throw new Error('Expected a v1 authorization for one ticket');
  }
  const expiry = authorization.expiresAtUnixMs;
  if (typeof expiry !== 'bigint' || expiry <= 0n || expiry >= 1n << 64n) throw new Error('Invalid authorization expiry');
  const expiryBytes = new Uint8Array(8);
  new DataView(expiryBytes.buffer).setBigUint64(0, expiry);
  const domain = new Uint8Array(32);
  domain.set(new TextEncoder().encode('portkey:cardano-purchase:v1'));
  const fields = [
    domain, Uint8Array.of(PURCHASE_PERMIT_VERSION),
    decodeHex(authorization.sourceGenesisHash, 32, 'Midnight genesis hash'),
    decodeHex(authorization.sourceContractAddress, 32, 'Midnight contract address'),
    decodePermitId(authorization.permitId),
    uuidBytes(authorization.eventId, 'Event ID'),
    uuidBytes(authorization.tierId, 'Tier ID'),
    decodeBuyerPaymentKeyHash(authorization.buyerPaymentKeyHash),
    Uint8Array.of(1),
    decodeHex(authorization.destinationGenesisHash, 32, 'Cardano genesis hash'),
    decodeHex(authorization.destinationPolicyId, 28, 'Cardano policy ID'),
    expiryBytes,
  ];
  const message = new Uint8Array(fields.reduce((length, field) => length + field.length, 0));
  let offset = 0;
  for (const field of fields) {
    message.set(field, offset);
    offset += field.length;
  }
  return message;
}
