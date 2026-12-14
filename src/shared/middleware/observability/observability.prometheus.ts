import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

import type { AuthMetrics, HistogramEntry, RequestMetrics } from './observability.types.ts';

const HISTOGRAM_METRIC = 'http_request_duration_seconds';
// One unref'ed Node sampler per process, not one per Express app or scrape.
const eventLoopDelay = monitorEventLoopDelay({ resolution: 10 });
eventLoopDelay.enable();

export function renderMetrics(requestMetrics: RequestMetrics, authMetrics: AuthMetrics): string {
  const auth = authMetrics.snapshot();
  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  const lines = [
    '# TYPE process_resident_memory_bytes gauge',
    `process_resident_memory_bytes ${memory.rss}`,
    '# TYPE nodejs_heap_size_used_bytes gauge',
    `nodejs_heap_size_used_bytes ${memory.heapUsed}`,
    '# TYPE nodejs_eventloop_utilization gauge',
    `nodejs_eventloop_utilization ${performance.eventLoopUtilization().utilization}`,
    '# TYPE process_cpu_user_seconds_total counter',
    `process_cpu_user_seconds_total ${cpu.user / 1e6}`,
    '# TYPE process_cpu_system_seconds_total counter',
    `process_cpu_system_seconds_total ${cpu.system / 1e6}`,
    '# TYPE nodejs_eventloop_delay_p99_seconds gauge',
    `nodejs_eventloop_delay_p99_seconds ${eventLoopDelay.percentile(99) / 1e9}`,
    '# TYPE nodejs_eventloop_delay_max_seconds gauge',
    `nodejs_eventloop_delay_max_seconds ${eventLoopDelay.max / 1e9}`,
    '# TYPE http_requests_in_flight gauge',
    `http_requests_in_flight ${requestMetrics.active()}`,
    '# TYPE users_registered_total counter',
    `users_registered_total ${auth.registrations}`,
    '# TYPE login_success_total counter',
    `login_success_total ${auth.loginSuccesses}`,
    '# TYPE login_failure_total counter',
    `login_failure_total ${auth.loginFailures}`,
    `# TYPE ${HISTOGRAM_METRIC} histogram`,
  ];

  for (const [labels, entry] of requestMetrics.entries()) {
    appendHistogram(lines, labels, entry);
  }

  return `${lines.join('\n')}\n`;
}

function appendHistogram(lines: string[], labels: string, entry: HistogramEntry): void {
  for (const { limit, count } of entry.buckets) {
    lines.push(`${HISTOGRAM_METRIC}_bucket{${labels},le="${limit / 1000}"} ${count}`);
  }
  lines.push(
    `${HISTOGRAM_METRIC}_bucket{${labels},le="+Inf"} ${entry.count}`,
    `${HISTOGRAM_METRIC}_count{${labels}} ${entry.count}`,
    `${HISTOGRAM_METRIC}_sum{${labels}} ${entry.sum / 1000}`,
  );
}
