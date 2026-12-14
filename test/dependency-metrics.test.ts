import assert from 'node:assert/strict';
import { test } from 'node:test';

import request from 'supertest';

import { buildApp } from '../src/bootstrap/build-app.ts';
import { createDependencyMetrics } from '../src/shared/utils/dependency-metrics.utils.ts';
import { createFakeDatabase, createTestConfig } from './helpers/start-test-server.ts';

test('dependency histograms use seconds, cumulative buckets and bounded labels', async (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const metrics = createDependencyMetrics();
  const separate = createDependencyMetrics();
  await metrics.observe('mysql_acquire', async () => {
    now += 10;
  });
  await metrics.observe('mysql_acquire', async () => {
    now += 6000;
  });
  const report = metrics.render();
  assert.ok(
    report.includes(
      'dependency_operation_duration_seconds_bucket{operation="mysql_acquire",le="0.005"} 0',
    ),
  );
  assert.ok(
    report.includes(
      'dependency_operation_duration_seconds_bucket{operation="mysql_acquire",le="0.01"} 1',
    ),
  );
  assert.ok(
    report.includes(
      'dependency_operation_duration_seconds_bucket{operation="mysql_acquire",le="+Inf"} 2',
    ),
  );
  assert.ok(
    report.includes('dependency_operation_duration_seconds_sum{operation="mysql_acquire"} 6.01'),
  );
  assert.ok(
    separate
      .render()
      .includes('dependency_operation_duration_seconds_count{operation="mysql_acquire"} 0'),
  );
});

test('authenticated metrics include dependency observations from the composition root', async () => {
  const metrics = createDependencyMetrics();
  await metrics.observe('redis_command', async () => 'OK');
  const config = { ...createTestConfig(), metricsToken: 'internal-test-token' };
  const app = await buildApp(config, createFakeDatabase(), undefined, metrics);
  await request(app).get('/metrics').expect(401);
  const { text } = await request(app)
    .get('/metrics')
    .set('Authorization', 'Bearer internal-test-token')
    .expect(200);
  assert.match(text, /^process_resident_memory_bytes /m);
  assert.ok(
    text.includes('dependency_operation_duration_seconds_count{operation="redis_command"} 1'),
  );
  const withoutMetrics = await buildApp(config, createFakeDatabase());
  const response = await request(withoutMetrics)
    .get('/metrics')
    .set('Authorization', 'Bearer internal-test-token')
    .expect(200);
  assert.doesNotMatch(response.text, /dependency_operation_duration_seconds/);
});

test('dependency failures are counted once and preserve the original error', async () => {
  const metrics = createDependencyMetrics();
  const failure = new Error('offline');
  const fail = (): never => {
    throw failure;
  };
  for (const work of [fail, () => Promise.reject(failure)]) {
    await assert.rejects(metrics.observe('redis_command', work), (error) => error === failure);
  }
  const lines = metrics.render().split('\n');
  assert.ok(
    lines.includes('dependency_operation_duration_seconds_count{operation="redis_command"} 2'),
  );
  assert.ok(lines.includes('dependency_operation_failures_total{operation="redis_command"} 2'));
});
