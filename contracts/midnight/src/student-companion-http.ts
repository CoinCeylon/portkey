import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { encodeUuid } from '../../../packages/sdk/purchase-permit.ts';
import {
  locatePurchasePermitHex,
  lowerHexToBytes,
} from '../../../packages/sdk/student-identity.ts';
import type {
  StudentCompanionErrorCode,
  StudentCompanionHealthResponse,
  StudentPermitClaimResponse,
  StudentPermitLocateRequest,
  StudentPermitLocateResponse,
} from '../../../packages/shared-types/student-companion.ts';

const hex32 = /^[0-9a-f]{64}$/;
const hex28 = /^[0-9a-f]{56}$/;
const fixtureBuyerPrefix = '11'.repeat(28);
const MAX_BODY_BYTES = 8192;

export class StudentCompanionError extends Error {
  readonly statusCode: number;
  readonly code: StudentCompanionErrorCode;

  constructor(statusCode: number, code: StudentCompanionErrorCode, message: string) {
    super(message);
    this.name = 'StudentCompanionError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface StudentPermitProver {
  readonly proofServerUrl: string;
  readonly configured: boolean;
  locate(input: StudentPermitLocateRequest): Promise<StudentPermitLocateResponse>;
  claim(input: {
    secret: Uint8Array;
    sourceNetwork: string;
    sourceGenesisHash: string;
    sourceContractAddress: string;
    eventId: string;
    tierId: string;
    buyerPaymentKeyHash: string;
  }): Promise<StudentPermitClaimResponse>;
}

export type StudentCompanionServerOptions = {
  port?: number;
  host?: string;
  pairingToken: string;
  allowedOrigins?: readonly string[];
  prover: StudentPermitProver;
};

function parseBearerOrHeaderToken(req: IncomingMessage): string | null {
  const explicit = req.headers['x-portkey-companion-token'];
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    return token || null;
  }
  return null;
}

function tokensMatch(expected: string, provided: string | null): boolean {
  if (!provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalizeOrigins(origins?: readonly string[]): Set<string> {
  const list = origins?.length ? origins : ['http://localhost:3000', 'http://127.0.0.1:3000'];
  const allowed = new Set<string>();
  for (const raw of list) {
    const parsed = new URL(raw);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin !== raw.replace(/\/$/, '')) {
      throw new Error(`Invalid companion allowed origin: ${raw}`);
    }
    allowed.add(parsed.origin);
  }
  return allowed;
}

function applySecurityHeaders(res: ServerResponse, allowedOrigin: string | null): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Origin, Access-Control-Request-Private-Network');
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Portkey-Companion-Token');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown, allowedOrigin: string | null): void {
  applySecurityHeaders(res, allowedOrigin);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new StudentCompanionError(413, 'INVALID_REQUEST', 'Request payload exceeds size limit.');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected JSON object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new StudentCompanionError(400, 'INVALID_REQUEST', 'Malformed JSON payload.');
  }
}

function requireHash32(value: unknown, label: string): string {
  if (typeof value !== 'string' || !hex32.test(value)) {
    throw new StudentCompanionError(400, 'INVALID_REQUEST', `${label} must be 64 lowercase hex characters.`);
  }
  return value;
}

function requireBuyerPkh(value: unknown): string {
  if (typeof value !== 'string' || !hex28.test(value) || /^0+$/.test(value) || value === fixtureBuyerPrefix) {
    throw new StudentCompanionError(400, 'INVALID_REQUEST', 'Invalid Cardano buyer payment key hash.');
  }
  return value;
}

function requireNetwork(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 64) {
    throw new StudentCompanionError(400, 'INVALID_REQUEST', 'Invalid Midnight source network.');
  }
  return value.trim();
}

function requireUuid(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new StudentCompanionError(400, 'INVALID_REQUEST', `${label} must be a canonical lowercase UUID.`);
  }
  try {
    encodeUuid(value, label);
    return value;
  } catch (err) {
    throw new StudentCompanionError(400, 'INVALID_REQUEST', err instanceof Error ? err.message : `Invalid ${label}.`);
  }
}

export async function startStudentCompanionServer(options: StudentCompanionServerOptions) {
  const bindHost = options.host ?? '127.0.0.1';
  if (bindHost !== '127.0.0.1') {
    throw new Error('Student companion service must bind strictly to 127.0.0.1.');
  }
  if (typeof options.pairingToken !== 'string' || options.pairingToken.trim().length < 32) {
    throw new Error('Student companion pairing token must be at least 32 characters.');
  }
  const pairingToken = options.pairingToken.trim();
  const allowedOrigins = normalizeOrigins(options.allowedOrigins);
  const inFlightClaims = new Map<string, Promise<StudentPermitClaimResponse>>();
  let claimQueue: Promise<unknown> = Promise.resolve();

  function enqueueClaim<T>(task: () => Promise<T>): Promise<T> {
    const next = claimQueue.then(task, task);
    claimQueue = next.catch(() => undefined);
    return next;
  }

  let listeningPort = options.port ?? 16301;

  const server = createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const path = (req.url ?? '/').split('?')[0];
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : null;
    const originAllowed = originHeader !== null && allowedOrigins.has(originHeader);
    const corsOrigin = originAllowed ? originHeader : null;

    try {
      const hostHeader = req.headers.host;
      if (hostHeader !== `127.0.0.1:${listeningPort}`) {
        throw new StudentCompanionError(403, 'FORBIDDEN_ORIGIN', 'Invalid companion Host header.');
      }

      if (method === 'OPTIONS') {
        if (!originAllowed) {
          throw new StudentCompanionError(403, 'FORBIDDEN_ORIGIN', 'Origin is not authorized for this companion.');
        }
        applySecurityHeaders(res, corsOrigin);
        res.statusCode = 204;
        res.end();
        return;
      }

      if (originHeader !== null && !originAllowed) {
        throw new StudentCompanionError(403, 'FORBIDDEN_ORIGIN', 'Origin is not authorized for this companion.');
      }

      if (method === 'GET' && path === '/health') {
        const body: StudentCompanionHealthResponse = {
          status: 'ok',
          service: 'portkey-student-companion',
          version: 1,
          originAllowed: originHeader === null ? true : originAllowed,
          configured: options.prover.configured,
          proofServerUrl: options.prover.proofServerUrl,
        };
        writeJson(res, 200, body, corsOrigin);
        return;
      }

      if (!originHeader || !originAllowed) {
        throw new StudentCompanionError(403, 'FORBIDDEN_ORIGIN', 'Browser origin header is required for companion actions.');
      }

      if (!tokensMatch(pairingToken, parseBearerOrHeaderToken(req))) {
        throw new StudentCompanionError(401, 'UNAUTHORIZED_COMPANION', 'Invalid or missing student companion pairing token.');
      }

      if (method === 'POST' && path === '/v1/permits/locate') {
        const body = await readJsonBody(req);
        const locateInput: StudentPermitLocateRequest = {
          sourceNetwork: requireNetwork(body.sourceNetwork),
          sourceGenesisHash: requireHash32(body.sourceGenesisHash, 'sourceGenesisHash'),
          sourceContractAddress: requireHash32(body.sourceContractAddress, 'sourceContractAddress'),
          permitId: requireHash32(body.permitId, 'permitId'),
        };
        const result = await options.prover.locate(locateInput);
        writeJson(res, 200, result, corsOrigin);
        return;
      }

      if (method === 'POST' && path === '/v1/permits/claim') {
        const body = await readJsonBody(req);
        const secretHex = requireHash32(body.studentSecretHex, 'studentSecretHex');
        if (/^0+$/.test(secretHex)) {
          throw new StudentCompanionError(400, 'INVALID_REQUEST', 'Student secret cannot be all zero bytes.');
        }
        const sourceNetwork = requireNetwork(body.sourceNetwork);
        const sourceGenesisHash = requireHash32(body.sourceGenesisHash, 'sourceGenesisHash');
        const sourceContractAddress = requireHash32(body.sourceContractAddress, 'sourceContractAddress');
        const eventId = requireUuid(body.eventId, 'Event ID');
        const tierId = requireUuid(body.tierId, 'Tier ID');
        const buyerPaymentKeyHash = requireBuyerPkh(body.buyerPaymentKeyHash);

        const secret = lowerHexToBytes(secretHex, 32, 'studentSecretHex');
        let permitId: string;
        try {
          permitId = locatePurchasePermitHex(
            sourceContractAddress,
            { eventId, tierId, buyerPaymentKeyHash },
            secret,
          );
        } catch (err) {
          secret.fill(0);
          throw err;
        }

        const flightKey = `${sourceGenesisHash}:${sourceContractAddress}:${permitId}`;
        let promise = inFlightClaims.get(flightKey);
        if (promise) {
          secret.fill(0);
        } else {
          const runClaim = async (): Promise<StudentPermitClaimResponse> => {
            try {
              return await options.prover.claim({
                secret,
                sourceNetwork,
                sourceGenesisHash,
                sourceContractAddress,
                eventId,
                tierId,
                buyerPaymentKeyHash,
              });
            } finally {
              secret.fill(0);
            }
          };
          promise = enqueueClaim(runClaim).finally(() => {
            inFlightClaims.delete(flightKey);
          });
          inFlightClaims.set(flightKey, promise);
        }

        const result = await promise;
        writeJson(res, 200, result, corsOrigin);
        return;
      }

      throw new StudentCompanionError(404, 'INVALID_REQUEST', 'Unknown companion endpoint.');
    } catch (error) {
      if (error instanceof StudentCompanionError) {
        writeJson(res, error.statusCode, { error: { code: error.code, message: error.message } }, corsOrigin);
        return;
      }
      const message = error instanceof Error ? error.message : 'Student companion request failed.';
      writeJson(res, 500, { error: { code: 'MIDNIGHT_UNAVAILABLE', message } }, corsOrigin);
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 16301, bindHost, () => {
      server.off('error', reject);
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        listeningPort = addr.port;
      }
      resolve();
    });
  });

  return {
    host: bindHost,
    port: listeningPort,
    url: `http://${bindHost}:${listeningPort}`,
    pairingToken,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
