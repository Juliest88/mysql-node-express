import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseLcov } from './coverage-html.ts';
import { QUALITY_THRESHOLDS } from './coverage-policy.ts';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));

const DEFAULT_PROFILE = 'source';
const DEFAULT_TEST_PATTERNS = Object.freeze(['test/**/*.test.ts']);

const COVERAGE_PROFILES = Object.freeze({
  source: Object.freeze(['src/**/*.ts']),
  scripts: Object.freeze(['scripts/**/*.ts']),
  all: Object.freeze(['src/**/*.ts', 'scripts/**/*.ts']),
});

const EXCLUDED_COVERAGE_PATTERNS = Object.freeze(['test/**', 'integration/**', 'node_modules/**']);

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

  // Only normalize the known full-suite glob; preserve other user paths verbatim.
  return [...new Set(patterns.map(normalizePattern))];
}

function normalizePattern(pattern) {
  const normalized = pattern.replace(/^(?:\.\/)+/, '');
  return DEFAULT_TEST_PATTERNS.includes(normalized) ? normalized : pattern;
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

function buildQualityArguments(quality) {
  return quality
    ? Object.entries(QUALITY_THRESHOLDS).map(
        ([metric, threshold]) => `--test-coverage-${metric}=${threshold}`,
      )
    : [];
}

/**
 * Build native Node.js test runner arguments.
 */
function buildArguments(patterns, includes, lcovPath, quality) {
  return [
    '--test',
    '--experimental-test-coverage',

    ...includes.map((pattern) => `--test-coverage-include=${pattern}`),

    ...buildQualityArguments(quality),
    ...EXCLUDED_COVERAGE_PATTERNS.map((pattern) => `--test-coverage-exclude=${pattern}`),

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
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }

    throw error;
  }
}

function readSourceDirectory(sourceRoot) {
  try {
    return readdirSync(sourceRoot, { recursive: true, withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Source directory not found: ${sourceRoot}`, { cause: error });
    }

    throw error;
  }
}

function collectSourceFiles(projectRoot) {
  const files = readSourceDirectory(resolve(projectRoot, 'src'))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => resolve(entry.parentPath, entry.name));

  if (files.length === 0) {
    throw new Error('No application source files found');
  }

  return files;
}

function collectRecordedFiles(projectRoot, lcovPath) {
  return new Set(
    parseLcov(readFileSync(lcovPath, 'utf8')).flatMap(({ file }) =>
      file === null ? [] : [resolve(projectRoot, file)],
    ),
  );
}

/**
 * Native coverage only records loaded modules. A full source gate must also
 * reject a missing source file, even if recorded coverage is 100%.
 */
export function findMissingSourceFiles(projectRoot, lcovPath) {
  const files = collectSourceFiles(projectRoot);
  const recorded = collectRecordedFiles(projectRoot, lcovPath);
  return files.filter((file) => !recorded.has(file)).sort();
}

/**
 * Determine whether the run uses the complete default test suite.
 */
function isTargetedRun(targets) {
  return (
    targets.length !== DEFAULT_TEST_PATTERNS.length ||
    targets.some((pattern, index) => pattern !== DEFAULT_TEST_PATTERNS[index])
  );
}

/**
 * Enforce the full source profile for quality gate runs.
 */
function validateQualityRun({ quality, profile, targeted }) {
  if (quality && (profile !== DEFAULT_PROFILE || targeted)) {
    throw new Error('Quality gate requires the complete application source test suite');
  }
}

/**
 * Evaluate the native runner result and coverage artifacts.
 */
function evaluateCoverage({ quality, projectRoot, lcovPath, exitCode }) {
  const reportExists = hasCoverageReport(lcovPath);
  const missingFiles =
    quality && exitCode === 0 && reportExists ? findMissingSourceFiles(projectRoot, lcovPath) : [];
  const success = exitCode === 0 && reportExists && missingFiles.length === 0;

  return {
    success,
    exitCode: exitCode || (success ? 0 : 1),
    missingFiles,
    reportExists,
  };
}

/**
 * Public coverage runner.
 */
export function runCoverage({
  patterns = DEFAULT_TEST_PATTERNS,
  profile = DEFAULT_PROFILE,
  projectRoot = PROJECT_ROOT,
  execute = spawnSync,
  quality = false,
} = {}) {
  const started = performance.now();

  const targets = validatePatterns(patterns);
  const includes = resolveProfile(profile);

  const targeted = isTargetedRun(targets);
  validateQualityRun({ quality, profile, targeted });

  const directory = resolveReportDirectory(projectRoot, profile, targeted);

  const reports = prepareReports(directory);

  const args = buildArguments(targets, includes, reports.lcovPath, quality);

  const exitCode = executeTests(args, projectRoot, execute);

  const result = evaluateCoverage({
    quality,
    projectRoot,
    lcovPath: reports.lcovPath,
    exitCode,
  });

  return {
    ...result,
    profile,
    targeted,
    patterns: targets,
    ...reports,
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

  for (const file of report.missingFiles) {
    console.error(`Source file missing from coverage: ${file}`);
  }

  if (!report.success) {
    console.error('Coverage run failed.');
  }
}

/**
 * Parse CLI options before the positional separator.
 */
export function parseCliArgs(argv, env = process.env) {
  const separator = argv.indexOf('--');
  const options = separator === -1 ? argv : argv.slice(0, separator);
  const positional = separator === -1 ? [] : argv.slice(separator + 1);
  const patterns = [...options.filter((arg) => arg !== '--quality'), ...positional];

  return {
    patterns: patterns.length ? patterns : DEFAULT_TEST_PATTERNS,
    profile: env.COVERAGE_PROFILE ?? DEFAULT_PROFILE,
    quality: options.includes('--quality'),
  };
}

/**
 * CLI entry point.
 */
function runCli() {
  try {
    const report = runCoverage(parseCliArgs(process.argv.slice(2)));

    printReport(report);

    process.exitCode = report.exitCode;
  } catch (error) {
    console.error(`Coverage error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
