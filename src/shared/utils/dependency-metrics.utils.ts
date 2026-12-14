import { performance } from 'node:perf_hooks';

const BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5] as const;

type Operation = 'mysql_acquire' | 'redis_command';

interface Samples {
  count: number;
  sum: number;
  failures: number;
  buckets: number[];
}

/** Fixed operation names; no SQL, Redis keys or request data are recorded. */
export function createDependencyMetrics() {
  const samples = new Map<Operation, Samples>();
  for (const operation of ['mysql_acquire', 'redis_command'] as const) {
    samples.set(operation, { count: 0, sum: 0, failures: 0, buckets: BUCKETS.map(() => 0) });
  }
  let acquisitionTimeouts = 0;
  let lateReleases = 0;

  async function observe<T>(operation: Operation, work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    const entry = samples.get(operation)!;
    function record() {
      const seconds = (performance.now() - started) / 1000;
      entry.count++;
      entry.sum += seconds;
      BUCKETS.forEach((limit, index) => {
        if (seconds <= limit) entry.buckets[index]!++;
      });
    }

    let result: T;
    try {
      result = await work();
    } catch (error) {
      entry.failures++;
      record();
      throw error;
    }
    record();
    return result;
  }

  return {
    observe,
    acquisitionTimedOut() {
      acquisitionTimeouts++;
    },
    lateConnectionReleased() {
      lateReleases++;
    },
    render(): string {
      const name = 'dependency_operation_duration_seconds';
      const lines = [
        '# TYPE mysql_acquisition_timeouts_total counter',
        `mysql_acquisition_timeouts_total ${acquisitionTimeouts}`,
        '# TYPE mysql_late_connection_releases_total counter',
        `mysql_late_connection_releases_total ${lateReleases}`,
      ];
      lines.push(`# TYPE ${name} histogram`);
      for (const [operation, entry] of samples) {
        const label = `operation="${operation}"`;
        BUCKETS.forEach((limit, index) => {
          lines.push(`${name}_bucket{${label},le="${limit}"} ${entry.buckets[index]}`);
        });
        lines.push(
          `${name}_bucket{${label},le="+Inf"} ${entry.count}`,
          `${name}_count{${label}} ${entry.count}`,
          `${name}_sum{${label}} ${entry.sum}`,
        );
      }
      lines.push('# TYPE dependency_operation_failures_total counter');
      for (const [operation, entry] of samples) {
        lines.push(
          `dependency_operation_failures_total{operation="${operation}"} ${entry.failures}`,
        );
      }
      return `${lines.join('\n')}\n`;
    },
  };
}

export type DependencyMetrics = ReturnType<typeof createDependencyMetrics>;
