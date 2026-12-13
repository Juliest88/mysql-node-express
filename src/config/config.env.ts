import { DEFAULTS, ENVIRONMENTS } from './config.constants.ts';
import { ConfigError } from './config.errors.ts';
import type { EnvReader } from './config.types.ts';

/**
 * Environment reader: centralizes parsing and validation of single variables.
 */
export function createEnvReader(env: Record<string, string | undefined>): EnvReader {
  function hasNonEmptyRawValue(key: string) {
    return (env[key] ?? '').length > 0;
  }

  function optional(key: string) {
    return env[key]?.trim() || undefined;
  }

  function withFallback<T>(key: string, value: T | undefined, fallback: T | undefined): T {
    const result = value ?? fallback;

    if (result === undefined) {
      throw new ConfigError(`Missing or empty environment variable: ${key}`);
    }

    return result;
  }

  /**
   * Trimmed value.
   */
  function string(key: string, fallback?: string) {
    return withFallback(key, optional(key), fallback);
  }

  /**
   * Untrimmed value, since whitespace can be part of a secret.
   */
  function secret(key: string, fallback?: string) {
    return withFallback(key, optional(key) ? env[key] : undefined, fallback);
  }

  function integer(key: string, fallback: number, min: number, max: number) {
    const raw = optional(key);

    if (raw && !/^\d+$/.test(raw)) {
      throw new ConfigError(`Invalid ${key}: expected a decimal integer`);
    }

    const value = raw ? Number(raw) : fallback;

    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new ConfigError(`Invalid ${key}: expected an integer between ${min} and ${max}`);
    }

    return value;
  }

  function enumValue<T extends string>(key: string, fallback: T, allowed: ReadonlySet<T>): T {
    const value = string(key, fallback) as T;

    if (!allowed.has(value)) {
      throw new ConfigError(`Invalid ${key}: expected one of ${[...allowed].join(', ')}`);
    }

    return value;
  }

  function list(key: string) {
    const values = (env[key] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    return [...new Set(values)];
  }

  return Object.freeze({ hasNonEmptyRawValue, optional, string, secret, integer, enumValue, list });
}

export function readNodeEnv(value: string | undefined) {
  return createEnvReader({ NODE_ENV: value }).enumValue(
    'NODE_ENV',
    DEFAULTS.environment,
    ENVIRONMENTS,
  );
}
