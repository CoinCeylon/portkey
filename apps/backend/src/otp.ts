import { createHmac, randomInt } from 'node:crypto';

export const minute = 60_000;
export const otpLifetime = 5 * minute;
export const resendCooldown = minute;
export const otpRateWindow = 15 * minute;

export function generateOtp(): string {
  return randomInt(1_000_000).toString().padStart(6, '0');
}

export function keyedDigest(key: Buffer, purpose: string, ...parts: string[]): string {
  return createHmac('sha256', key).update(JSON.stringify([purpose, ...parts])).digest('hex');
}
