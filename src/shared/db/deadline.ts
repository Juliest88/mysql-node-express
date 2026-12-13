import type { InfrastructureErrorCode } from '../errors/infrastructure-error.ts';
import { unavailable } from './database-errors.ts';

/**
 * Bounds the caller's wait. The owner of the resource is responsible for cleanup.
 */
export async function withDeadline<T>(
  operation: Promise<T>,
  timeoutMs: number,
  code: InfrastructureErrorCode,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(unavailable(code)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
