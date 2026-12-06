import { mkdirSync, rmSync, statSync } from 'node:fs';

import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));

const DEFAULT_TEST_PATTERNS = Object.freeze(['test/*.test.js']);

const COVERAGE_PROFILES = Object.freeze({
  source: Object.freeze(['src/**/*.js']),

  scripts: Object.freeze(['scripts/**/*.js']),

  all: Object.freeze(['src/**/*.js', 'scripts/**/*.js']),
});

const DEFAULT_PROFILE = 'source';

/**
 * Resolve a coverage profile.
 */
function resolveProfile(profile) {
  if (!Object.hasOwn(COVERAGE_PROFILES, profile)) {
    throw new Error(
      `Unknown coverage profile: ${profile}. ` +
        `Available profiles: ${Object.keys(COVERAGE_PROFILES).join(', ')}`,
    );
  }

  return COVERAGE_PROFILES[profile];
}

/**
 * Validate test targets.
 *
 * Prevent Node.js CLI options from being injected
 * through positional test arguments.
 */
function validatePatterns(patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error('At least one test pattern is required');
  }

  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || pattern.trim().length === 0 || pattern.startsWith('-')) {
      throw new Error(`Invalid test pattern: ${pattern}`);
    }
  }

  return [...new Set(patterns)];
}

/**
 * Keep full, script and targeted coverage reports separate.
 */
function resolveReportDirectory(projectRoot, profile, targeted) {
  const root = resolve(projectRoot, 'coverage');

  if (targeted) {
    return join(root, 'targeted', profile);
  }

  return profile === DEFAULT_PROFILE ? root : join(root, profile);
}

/**
 * Remove stale artifacts before starting a new run.
 */
function prepareReports(directory) {
  mkdirSync(directory, { recursive: true });

  const lcovPath = join(directory, 'lcov.info');
  const htmlPath = join(directory, 'index.html');

  rmSync(lcovPath, { force: true });
  rmSync(htmlPath, { force: true });

  return {
    lcovPath,
    htmlPath,
  };
}

/**
 * Build native Node.js test runner arguments.
 */
function buildArguments(patterns, includes, lcovPath) {
  return [
    '--test',
    '--experimental-test-coverage',

    ...includes.map((pattern) => `--test-coverage-include=${pattern}`),

    '--test-coverage-exclude=test/**',
    '--test-coverage-exclude=integration/**',
    '--test-coverage-exclude=node_modules/**',

    '--test-reporter=spec',
    '--test-reporter-destination=stdout',

    '--test-reporter=lcov',
    `--test-reporter-destination=${lcovPath}`,

    '--',
    ...patterns,
  ];
}

/**
 * Execute the test runner using the current Node runtime.
 */
function executeTests(args, projectRoot, execute) {
  const result = execute(process.execPath, args, {
    cwd: projectRoot,
    stdio: 'inherit',
    windowsHide: true,
    shell: false,
  });

  if (result.error) {
    throw new Error(`Failed to start test runner: ${result.error.message}`, {
      cause: result.error,
    });
  }

  if (result.signal) {
    throw new Error(`Test runner terminated by signal: ${result.signal}`);
  }

  return result.status ?? 1;
}

/**
 * Verify that a usable coverage artifact was created.
 */
function hasCoverageReport(path) {
  try {
    const stats = statSync(path);

    return stats.isFile() && stats.size > 0;
  } catch (error) {
    if (error.code === 'ENOENT') return false;

    throw error;
  }
}

/**
 * Public coverage runner.
 */
export function runCoverage({
  patterns = DEFAULT_TEST_PATTERNS,
  profile = DEFAULT_PROFILE,
  projectRoot = PROJECT_ROOT,
  execute = spawnSync,
} = {}) {
  const started = performance.now();

  const targets = validatePatterns(patterns);
  const includes = resolveProfile(profile);

  const targeted =
    targets.length !== DEFAULT_TEST_PATTERNS.length ||
    targets.some((pattern, index) => pattern !== DEFAULT_TEST_PATTERNS[index]);

  const directory = resolveReportDirectory(projectRoot, profile, targeted);

  const reports = prepareReports(directory);

  const args = buildArguments(targets, includes, reports.lcovPath);

  const exitCode = executeTests(args, projectRoot, execute);

  const reportExists = hasCoverageReport(reports.lcovPath);

  return {
    success: exitCode === 0 && reportExists,
    exitCode: exitCode || (reportExists ? 0 : 1),
    profile,
    targeted,
    patterns: targets,
    reportExists,
    lcovPath: reports.lcovPath,
    htmlPath: reports.htmlPath,
    durationMs: Number((performance.now() - started).toFixed(2)),
  };
}

/**
 * CLI presentation.
 */
function printReport(report) {
  console.log(`\nCoverage profile: ${report.profile}`);
  console.log(`Duration: ${report.durationMs}ms`);

  if (report.targeted) {
    console.log('Coverage mode: targeted');
  }

  if (report.reportExists) {
    console.log(`LCOV report: ${report.lcovPath}`);
  } else {
    console.error('LCOV report was not generated.');
  }

  if (!report.success) {
    console.error('Coverage run failed.');
  }
}

/**
 * CLI entry point.
 */
function runCli() {
  try {
    const patterns = process.argv.slice(2);

    const report = runCoverage({
      patterns: patterns.length ? patterns : DEFAULT_TEST_PATTERNS,

      profile: process.env.COVERAGE_PROFILE ?? DEFAULT_PROFILE,
    });

    printReport(report);

    process.exitCode = report.exitCode;
  } catch (error) {
    console.error(`Coverage error: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
