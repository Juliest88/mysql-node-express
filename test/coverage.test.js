import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { findMissingSourceFiles, parseCliArgs, runCoverage } from '../scripts/coverage.js';
import { analyzeCoverage, parseLcov } from '../scripts/coverage-html.js';
import { QUALITY_THRESHOLDS } from '../scripts/coverage-policy.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'coverage-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src', 'nested'), { recursive: true });
  writeFileSync(join(root, 'src', 'loaded.js'), 'export const loaded = true;\n');
  writeFileSync(join(root, 'src', 'nested', 'missing.js'), 'export const missing = true;\n');
  writeFileSync(join(root, 'src', 'config.json'), '{}');
  return root;
}

function lcov(file, covered = 1) {
  return `SF:${file}\nLH:${covered}\nLF:1\nBRH:1\nBRF:1\nFNH:1\nFNF:1\nend_of_record\n`;
}

function runner(trace, status = 0) {
  return (_command, args) => {
    const prefix = '--test-reporter-destination=';
    const destination = args.find((arg) => arg.startsWith(prefix) && arg !== `${prefix}stdout`);
    assert.ok(destination);
    for (const [metric, threshold] of Object.entries(QUALITY_THRESHOLDS)) {
      assert.ok(args.includes(`--test-coverage-${metric}=${threshold}`));
    }
    writeFileSync(destination.slice(prefix.length), trace);
    return { status };
  };
}

test('coverage report defaults to the same 100% thresholds as the native gate', () => {
  const report = analyzeCoverage(parseLcov(lcov('src/example.js', 0)));
  assert.deepEqual(report.thresholds, QUALITY_THRESHOLDS);
  assert.equal(report.passed, false);
  assert.equal(report.rows[0].status, 'failed');
  assert.equal(analyzeCoverage(parseLcov(lcov('src/example.js'))).passed, true);
});

test('source inventory ignores JSON and recognizes relative and absolute LCOV paths', (t) => {
  const root = fixture(t);
  const trace = join(root, 'report.info');
  writeFileSync(trace, lcov('src/loaded.js'));
  assert.deepEqual(findMissingSourceFiles(root, trace), [join(root, 'src/nested/missing.js')]);
  writeFileSync(trace, lcov('src/loaded.js') + lcov(join(root, 'src/nested/missing.js')));
  assert.deepEqual(findMissingSourceFiles(root, trace), []);
});

test('quality gate rejects missing source files even when native tests pass', (t) => {
  const root = fixture(t);
  const report = runCoverage({
    projectRoot: root,
    quality: true,
    execute: runner(lcov('src/loaded.js')),
  });
  assert.equal(report.success, false);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.missingFiles, [join(root, 'src/nested/missing.js')]);
});

test('quality gate succeeds for complete coverage and preserves native failures', (t) => {
  const root = fixture(t);
  const trace = lcov('src/loaded.js') + lcov('src/nested/missing.js');
  const options = { projectRoot: root, quality: true };
  assert.equal(runCoverage({ ...options, execute: runner(trace) }).success, true);
  assert.equal(runCoverage({ ...options, execute: runner(trace, 7) }).exitCode, 7);
});

test('quality gate refuses targeted tests and alternate coverage profiles', () => {
  assert.throws(
    () => runCoverage({ quality: true, patterns: ['test/coverage.test.js'] }),
    /complete application source test suite/,
  );
  assert.throws(
    () => runCoverage({ quality: true, profile: 'scripts' }),
    /complete application source test suite/,
  );
});

test('CLI accepts quality before or after the default suite', () => {
  const pattern = 'test/**/*.test.js';
  const expected = { patterns: [pattern], profile: 'source', quality: true };
  assert.deepEqual(parseCliArgs(['--quality', pattern], {}), expected);
  assert.deepEqual(parseCliArgs([pattern, '--quality'], {}), expected);
  assert.deepEqual(parseCliArgs(['--quality'], {}), expected);
});

test('CLI respects the separator and rejects unsupported options', () => {
  const options = parseCliArgs(['--', '--quality'], {});
  assert.equal(options.quality, false);
  assert.deepEqual(options.patterns, ['--quality']);
  assert.throws(() => runCoverage(options), /Invalid test pattern/);
  assert.throws(() => runCoverage(parseCliArgs(['--unknown'], {})), /Invalid test pattern/);
});

test('CLI preserves the selected profile and positional test patterns', () => {
  assert.deepEqual(parseCliArgs(['--', 'test/coverage.test.js'], { COVERAGE_PROFILE: 'scripts' }), {
    patterns: ['test/coverage.test.js'],
    profile: 'scripts',
    quality: false,
  });
});

test('quality gate normalizes and deduplicates the default suite glob', (t) => {
  const root = fixture(t);
  const trace = lcov('src/loaded.js') + lcov('src/nested/missing.js');
  const report = runCoverage({
    projectRoot: root,
    quality: true,
    patterns: ['./test/**/*.test.js', 'test/**/*.test.js', '././test/**/*.test.js'],
    execute: runner(trace),
  });
  assert.equal(report.success, true);
  assert.equal(report.targeted, false);
  assert.deepEqual(report.patterns, ['test/**/*.test.js']);
});

test('source inventory reports a missing or empty source directory', (t) => {
  const root = fixture(t);
  const trace = join(root, 'report.info');
  rmSync(join(root, 'src'), { recursive: true });
  assert.throws(() => findMissingSourceFiles(root, trace), /Source directory not found/);
  mkdirSync(join(root, 'src'));
  assert.throws(() => findMissingSourceFiles(root, trace), /No application source files found/);
});

test('coverage removes stale reports and preserves the HTML path on failure', (t) => {
  const root = fixture(t);
  const directory = join(root, 'coverage');
  mkdirSync(directory);
  const htmlPath = join(directory, 'index.html');
  const lcovPath = join(directory, 'lcov.info');
  writeFileSync(htmlPath, 'stale HTML');
  writeFileSync(lcovPath, 'stale LCOV');
  const report = runCoverage({
    projectRoot: root,
    quality: true,
    execute: () => ({ status: 1 }),
  });
  assert.equal(report.htmlPath, htmlPath);
  assert.equal(report.lcovPath, lcovPath);
  assert.equal(report.success, false);
  assert.equal(report.reportExists, false);
  assert.equal(existsSync(htmlPath), false);
  assert.equal(existsSync(lcovPath), false);
});
