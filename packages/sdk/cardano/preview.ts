// Synthetic wallet identifiers used in the browser preview and public permit vectors.
const synthetic = new Set(['11'.repeat(28), '22'.repeat(28), '33'.repeat(28),
  '303132333435363738393a3b3c3d3e3f404142434445464748494a4b']);

export function usesFixtureBuyer(paymentKeyHash: string) {
  return synthetic.has(paymentKeyHash.toLowerCase());
}
