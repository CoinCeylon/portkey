/** Parse canonical CIP-19 raw hex for a Shelley testnet payment key address. */
export function parseCardanoPaymentAddress(addressHex: string) {
  if (typeof addressHex !== 'string' || (addressHex.length !== 58 && addressHex.length !== 114) ||
      /[^0-9a-f]/.test(addressHex)) return null;

  const header = Number.parseInt(addressHex.slice(0, 2), 16);
  const type = header >>> 4;
  if ((header & 0x0f) !== 0) return null;
  const paymentKeyHash = addressHex.slice(2, 58);

  if ((type === 0 || type === 2) && addressHex.length === 114) {
    return { kind: 'base' as const, paymentKeyHash };
  }
  if (type === 6 && addressHex.length === 58) {
    return { kind: 'enterprise' as const, paymentKeyHash };
  }
  return null;
}
