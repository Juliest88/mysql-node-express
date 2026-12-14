import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';

import { findMissingSourceFiles, parseCliArgs, runCoverage } from '../scripts/coverage/coverage.ts';
import { analyzeCoverage, parseLcov } from '../scripts/coverage/coverage-analysis.ts';
import { renderHtml } from '../scripts/coverage/coverage-html.ts';
import { QUALITY_THRESHOLDS } from '../scripts/coverage/coverage-policy.ts';

type CoverageOptions = NonNullable<Parameters<typeof runCoverage>[0]>;
type CoverageExecute = NonNullable<CoverageOptions['execute']>;
type RunnerOutput = ReturnType<CoverageExecute>;

const DEFAULT_SUITE_GLOB = 'test/**/*.test.ts';
const LOADED_FILE = 'src/loaded.ts';
const MISSING_FILE = 'src/nested/missing.ts';

function createProjectFixture(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'coverage-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, 'src', 'nested'), { recursive: true });
  writeFileSync(join(root, LOADED_FILE), 'export const loaded = true;\n');
  writeFileSync(join(root, MISSING_FILE), 'export const missing = true;\n');
  writeFileSync(join(root, 'src', 'config.json'), '{}');

  return root;
}

function buildLcovRecord(file: string, covered = 1): string {
  return `SF:${file}\nLH:${covered}\nLF:1\nBRH:1\nBRF:1\nFNH:1\nFNF:1\nend_of_record\n`;
}

const PARTIAL_TRACE = buildLcovRecord(LOADED_FILE);
const COMPLETE_TRACE = PARTIAL_TRACE + buildLcovRecord(MISSING_FILE);

/** Fakes the native test run by writing `trace` to the requested LCOV destination. */
function createRunner(trace: string, status = 0): CoverageExecute {
  return ((_command: string, args: readonly string[] = []): RunnerOutput => {
    const prefix = '--test-reporter-destination=';
    const destination = args.find((arg) => arg.startsWith(prefix) && arg !== `${prefix}stdout`);
    assert.ok(destination);

    for (const [metric, threshold] of Object.entries(QUALITY_THRESHOLDS)) {
      assert.ok(args.includes(`--test-coverage-${metric}=${threshold}`));
    }

    writeFileSync(destination.slice(prefix.length), trace);
    return { status } as RunnerOutput;
  }) as CoverageExecute;
}

/** Stops a broken input guard from launching the real test suite. */
const unexpectedRun: CoverageExecute = (): never =>
  assert.fail('the test runner should not be started');

test('coverage report defaults to the same 100% thresholds as the native gate', () => {
  const analyze = (covered: number) =>
    analyzeCoverage(parseLcov(buildLcovRecord('src/example.ts', covered)));

  const failedReport = analyze(0);
  assert.deepEqual(failedReport.thresholds, QUALITY_THRESHOLDS);
  assert.equal(failedReport.passed, false);
  assert.equal(failedReport.rows[0]?.status, 'failed');

  assert.equal(analyze(1).passed, true);
});

test('coverage report encodes filename punctuation in text and quoted attributes', () => {
  const name = `src/a<&>"'.ts`;
  const escaped = 'src/a&lt;&amp;&gt;&quot;&#39;.ts';
  const report = analyzeCoverage(parseLcov(buildLcovRecord(name)));
  const html = renderHtml(report);
  assert.ok(html.includes(`data-file="${escaped}"`));
  assert.ok(html.includes(`<code>${escaped}</code>`));
  assert.ok(!html.includes(name));
});

test('source inventory ignores JSON and TS declarations and handles relative and absolute LCOV paths', (t) => {
  const root = createProjectFixture(t);
  const trace = join(root, 'report.info');
  writeFileSync(join(root, 'src', 'ports.d.ts'), 'export interface Port { ready(): boolean }');

  writeFileSync(trace, PARTIAL_TRACE);
  assert.deepEqual(findMissingSourceFiles(root, trace), [join(root, MISSING_FILE)]);

  writeFileSync(trace, PARTIAL_TRACE + buildLcovRecord(join(root, MISSING_FILE)));
  assert.deepEqual(findMissingSourceFiles(root, trace), []);
});

test('source inventory skips erased type modules but covers runtime code regardless of filename', (t) => {
  const root = createProjectFixture(t);
  const trace = join(root, 'report.info');
  const types = join(root, 'src', 'model.types.ts');
  const ports = join(root, 'src', 'model.ports.ts');
  const runtime = join(root, 'src', 'runtime.types.ts');
  const sideEffect = join(root, 'src', 'side-effect.types.ts');

  writeFileSync(types, 'export interface Model { id: number }\nexport type Id = number;');
  writeFileSync(ports, "import type { Model } from './model.types.ts';\nexport type { Model };");
  writeFileSync(runtime, 'export const marker = true;');
  writeFileSync(sideEffect, "import './runtime.types.ts';");
  writeFileSync(trace, COMPLETE_TRACE);

  assert.deepEqual(findMissingSourceFiles(root, trace), [runtime, sideEffect]);
});

test('source inventory reports a missing or empty source directory', (t) => {
  const root = createProjectFixture(t);
  const source = join(root, 'src');
  const trace = join(root, 'report.info');

  rmSync(source, { recursive: true });
  assert.throws(() => findMissingSourceFiles(root, trace), /Source directory not found/);

  mkdirSync(source);
  assert.throws(() => findMissingSourceFiles(root, trace), /No application source files found/);
});

test('quality gate rejects missing source files even when native tests pass', (t) => {
  const root = createProjectFixture(t);
  const report = runCoverage({
    projectRoot: root,
    quality: true,
    execute: createRunner(PARTIAL_TRACE),
  });

  assert.equal(report.success, false);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.missingFiles, [join(root, MISSING_FILE)]);
});

test('quality gate succeeds for complete coverage and preserves native failures', (t) => {
  const options = { projectRoot: createProjectFixture(t), quality: true };
  const run = (status: number) =>
    runCoverage({ ...options, execute: createRunner(COMPLETE_TRACE, status) });

  assert.equal(run(0).success, true);
  assert.equal(run(7).exitCode, 7);
});

test('quality gate normalizes and deduplicates the default suite glob', (t) => {
  const report = runCoverage({
    projectRoot: createProjectFixture(t),
    quality: true,
    patterns: ['./test/**/*.test.ts', DEFAULT_SUITE_GLOB, '././test/**/*.test.ts'],
    execute: createRunner(COMPLETE_TRACE),
  });

  assert.equal(report.success, true);
  assert.equal(report.targeted, false);
  assert.deepEqual(report.patterns, [DEFAULT_SUITE_GLOB]);
});

test('quality gate refuses targeted tests and alternate coverage profiles', () => {
  const overrides: Array<Partial<CoverageOptions>> = [
    { patterns: ['test/coverage.test.ts'] },
    { profile: 'scripts' },
  ];

  for (const override of overrides) {
    assert.throws(
      () => runCoverage({ ...override, quality: true, execute: unexpectedRun }),
      /complete application source test suite/,
    );
  }
});

test('CLI accepts quality before or after the default suite', () => {
  const expected = { patterns: [DEFAULT_SUITE_GLOB], profile: 'source', quality: true };

  for (const args of [
    ['--quality', DEFAULT_SUITE_GLOB],
    [DEFAULT_SUITE_GLOB, '--quality'],
    ['--quality'],
  ]) {
    assert.deepEqual(parseCliArgs(args, {}), expected);
  }
});

test('CLI respects the separator and rejects unsupported options', () => {
  const options = parseCliArgs(['--', '--quality'], {});
  assert.equal(options.quality, false);
  assert.deepEqual(options.patterns, ['--quality']);

  for (const invalid of [options, parseCliArgs(['--unknown'], {})]) {
    assert.throws(
      () => runCoverage({ ...invalid, execute: unexpectedRun }),
      /Invalid test pattern/,
    );
  }
});

test('CLI preserves the selected profile and positional test patterns', () => {
  assert.deepEqual(parseCliArgs(['--', 'test/coverage.test.ts'], { COVERAGE_PROFILE: 'scripts' }), {
    patterns: ['test/coverage.test.ts'],
    profile: 'scripts',
    quality: false,
  });
});

test('coverage removes stale reports and preserves the HTML path on failure', (t) => {
  const root = createProjectFixture(t);
  const directory = join(root, 'coverage');
  mkdirSync(directory);

  const htmlPath = join(directory, 'index.html');
  const lcovPath = join(directory, 'lcov.info');
  writeFileSync(htmlPath, 'stale HTML');
  writeFileSync(lcovPath, 'stale LCOV');

  const report = runCoverage({
    projectRoot: root,
    quality: true,
    execute: ((): RunnerOutput => ({ status: 1 }) as RunnerOutput) as CoverageExecute,
  });

  assert.equal(report.htmlPath, htmlPath);
  assert.equal(report.lcovPath, lcovPath);
  assert.equal(report.success, false);
  assert.equal(report.reportExists, false);
  assert.equal(existsSync(htmlPath), false);
  assert.equal(existsSync(lcovPath), false);
});

test('integration commands serialize files sharing the database', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const name of ['test:integration', 'test:coverage:integration']) {
    const command = manifest.scripts[name];
    assert.match(command, /(?:^|\s)--test-concurrency=1(?:\s|$)/, name);
    assert.match(command, /integration\/\*\.test\.ts/, name);
  }
});
