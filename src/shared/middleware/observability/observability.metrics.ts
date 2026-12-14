import type {
  AuthEvents,
  AuthMetrics,
  HistogramEntry,
  RequestMetrics,
} from './observability.types.ts';

const BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 5000] as const;

export function createRequestMetrics(): RequestMetrics {
  const counts: Map<string, HistogramEntry> = new Map();
  let inFlight = 0;

  return {
    start(): void {
      inFlight++;
    },
    active: () => inFlight,
    record(labels, duration): void {
      inFlight--;
      let entry = counts.get(labels);
      if (!entry) {
        entry = {
          count: 0,
          sum: 0,
          buckets: BUCKETS.map((limit) => ({ limit, count: 0 })),
        };

        counts.set(labels, entry);
      }
      entry.count++;
      entry.sum += duration;
      for (const bucket of entry.buckets) {
        if (duration <= bucket.limit) {
          bucket.count++;
        }
      }
    },

    entries() {
      return counts.entries();
    },
  };
}

export function createAuthMetrics(): AuthMetrics {
  const authEvents: AuthEvents = {
    registrations: 0,
    loginSuccesses: 0,
    loginFailures: 0,
  };

  return {
    registered(): void {
      authEvents.registrations++;
    },
    loginSucceeded(): void {
      authEvents.loginSuccesses++;
    },
    loginRejected(): void {
      authEvents.loginFailures++;
    },
    snapshot(): AuthEvents {
      return { ...authEvents };
    },
  };
}
