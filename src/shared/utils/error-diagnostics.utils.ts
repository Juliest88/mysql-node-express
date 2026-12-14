import { fileURLToPath } from 'node:url';

import {
  type InfrastructureErrorCode,
  REDIS_RATE_LIMIT_UNAVAILABLE,
} from '../errors/infrastructure-error.ts';

const SOURCE_URL = new URL('../../', import.meta.url);
const SOURCE_PATH = fileURLToPath(SOURCE_URL);
const MAX_STACK_FRAMES = 8;
// Do not retain function names, absolute paths, third-party frames or eval metadata.
const STACK_LOCATION = /(?:^\s*at |\()((?:file:\/\/\/|\/)[^()\r\n]+):(\d{1,8}):(\d{1,8})\)?$/;
const SOURCE_FILE = /^(?:[a-z][a-z0-9-]*\/)*[a-z][a-z0-9.-]*\.(?:js|ts)$/i;

const SAFE_NAMES: ReadonlySet<unknown> = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'AggregateError',
  'HttpException',
  'DomainError',
  'InfrastructureError',
  'ConfigError',
]);

const INFRASTRUCTURE_DIAGNOSTICS = {
  DATABASE_CONFLICT: 'Database constraint conflict',
  DATABASE_INVALID_VALUE: 'Database rejected a field value',
  DATABASE_MISSING_REFERENCE: 'Database reference not found',
  DB_DEADLOCK: 'Database deadlock',
  DB_ACQUIRE_TIMEOUT: 'Database connection acquisition timed out',
  DB_COMMAND_TIMEOUT: 'Database operation timed out',
  DB_UNAVAILABLE: 'Database unavailable',
  DB_SCHEMA_NOT_READY: 'Database schema is not ready',
  [REDIS_RATE_LIMIT_UNAVAILABLE]: 'Redis-backed rate limiter is unavailable',
} satisfies Record<InfrastructureErrorCode | typeof REDIS_RATE_LIMIT_UNAVAILABLE, string>;

const DIAGNOSTICS = new Map<string, string>([
  ...Object.entries(INFRASTRUCTURE_DIAGNOSTICS),
  ['ECONNREFUSED', 'Dependency refused the connection'],
  ['ECONNRESET', 'Dependency connection reset'],
  ['ETIMEDOUT', 'Dependency connection timed out'],
  ['ENOTFOUND', 'Dependency address could not be resolved'],
]);

function sourceFrame(line: string): string | undefined {
  const match = STACK_LOCATION.exec(line);
  if (!match?.[1]) return undefined;
  const location = match[1];
  const root = location.startsWith(SOURCE_URL.href) ? SOURCE_URL.href : SOURCE_PATH;
  if (!location.startsWith(root)) return undefined;
  const file = location.slice(root.length);
  if (!SOURCE_FILE.test(file)) return undefined;
  return `src/${file}:${match[2]}:${match[3]}`;
}

function sourceFrames(error: Error): string[] {
  const prefix = `${Error.prototype.toString.call(error)}\n`;
  const stack = error.stack ?? '';
  // In V8 the header can span several lines if the original message is multiline.
  // Strip the entire header before scanning, so embedded text isn't mistaken for frames.
  if (!stack.startsWith(prefix)) return [];

  const frames: string[] = [];
  for (const line of stack.slice(prefix.length).split('\n')) {
    const frame = sourceFrame(line);
    if (!frame) continue;
    frames.push(frame);
    if (frames.length === MAX_STACK_FRAMES) break;
  }
  return frames;
}

/** Describe errors without emitting dependency messages or request-derived text. */
export function safeErrorDiagnostics(error: unknown) {
  try {
    const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
    const reason = typeof code === 'string' ? DIAGNOSTICS.get(code) : undefined;
    const frames = error instanceof Error ? sourceFrames(error) : [];

    return {
      name: SAFE_NAMES.has(name) ? name : 'Error',
      ...(reason && { code }),
      diagnostic: reason ?? 'Unexpected server failure',
      ...(frames.length > 0 && { frames }),
    };
  } catch {
    // Untrusted error shapes can throw on property access; diagnostics must not block a response.
    return { name: 'Error', diagnostic: 'Unexpected server failure' };
  }
}
