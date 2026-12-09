import type { ErrorRequestHandler, RequestHandler } from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter: number | undefined;

  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiError(400, 'INVALID_REQUEST', 'Request does not match the documented schema');
  return result.data;
}

export function secureEqual(expected: string, actual: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

export type LogEntry = { requestId: string; method: string; status: number; durationMs: number };

export function requestLogging(log: (entry: LogEntry) => void): RequestHandler {
  return (req, res, next) => {
    const requestId = randomUUID();
    const start = performance.now();
    res.set('X-Request-Id', requestId);
    res.on('finish', () => log({
      requestId,
      method: corsMethods.includes(req.method) || req.method === 'OPTIONS' ? req.method : 'OTHER',
      status: res.statusCode,
      durationMs: Math.round(performance.now() - start),
    }));
    next();
  };
}

export function securityHeaders(secure: boolean): RequestHandler {
  return (_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    });
    if (secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  };
}

const corsMethods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
const corsHeaders = ['content-type', 'x-csrf-token'];

export function originPolicy(frontendOrigin: string): RequestHandler {
  return (req, res, next) => {
    const origin = req.get('Origin');
    const safe = req.method === 'GET' || req.method === 'HEAD';
    res.vary('Origin');
    if ((origin !== undefined || !safe) && origin !== frontendOrigin) {
      throw new ApiError(403, 'ORIGIN_FORBIDDEN', 'Origin is not allowed');
    }
    if (origin) {
      res.set('Access-Control-Allow-Origin', frontendOrigin);
      res.set('Access-Control-Allow-Credentials', 'true');
      res.set('Access-Control-Expose-Headers', 'Retry-After, X-Request-Id');
    }
    if (req.method === 'OPTIONS') {
      const method = req.get('Access-Control-Request-Method');
      const headers = req.get('Access-Control-Request-Headers')?.split(',').map((part) => part.trim().toLowerCase()) ?? [];
      res.vary('Access-Control-Request-Method');
      res.vary('Access-Control-Request-Headers');
      if (!method || !corsMethods.includes(method) || headers.some((header) => !corsHeaders.includes(header))) {
        throw new ApiError(403, 'PREFLIGHT_FORBIDDEN', 'Requested method or header is not allowed');
      }
      res.set('Access-Control-Allow-Methods', corsMethods.join(', '));
      res.set('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token');
      res.status(204).end();
      return;
    }
    next();
  };
}

export const jsonRequired: RequestHandler = (req, _res, next) => {
  if (!req.is('application/json')) {
    throw new ApiError(415, 'JSON_REQUIRED', 'Expected an application/json request');
  }
  next();
};

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  let problem = new ApiError(500, 'INTERNAL_ERROR', 'Unexpected server error');
  if (error instanceof ApiError) {
    problem = error;
  } else if (typeof error === 'object' && error && 'status' in error) {
    if (error.status === 400) problem = new ApiError(400, 'INVALID_REQUEST', 'Malformed request');
    if (error.status === 413) problem = new ApiError(413, 'BODY_TOO_LARGE', 'Request body is too large');
    if (error.status === 415) problem = new ApiError(415, 'JSON_REQUIRED', 'Unsupported request encoding');
  }
  if (problem.retryAfter !== undefined) res.set('Retry-After', String(problem.retryAfter));
  res.status(problem.status).json({ error: {
    code: problem.code, message: problem.message, requestId: res.get('X-Request-Id'),
  } });
};
