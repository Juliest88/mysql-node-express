import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));

const DEFAULT_ROOTS = Object.freeze(['src', 'test', 'scripts', 'integration']);

const SOURCE_EXTENSIONS = new Set(['.ts', '.js', '.mjs', '.cjs']);

const IGNORED_DIRECTORIES = new Set(['node_modules', 'coverage', 'dist', 'build']);

const DEFAULTS = Object.freeze({
  concurrency: Math.min(availableParallelism(), 8),
  timeoutMs: 10_000,
  maxBuffer: 1024 * 1024,
});

function isSourceFile(name) {
  return SOURCE_EXTENSIONS.has(extname(name));
}

function shouldSkipDirectory(name) {
  return name.startsWith('.') || IGNORED_DIRECTORIES.has(name);
}

/**
 * Discover source files without traversing ignored directories
 * or symbolic links.
 */
async function collectDirectory(root) {
  const files: string[] = [];
  const pending = [root];

  while (pending.length > 0) {
    const directory = pending.pop()!;

    const entries = await readdir(directory, {
      withFileTypes: true,
    });

    for (const entry of entries) {
      const path = join(directory, entry.name);

      if (entry.isDirectory()) {
        if (!shouldSkipDirectory(entry.name)) {
          pending.push(path);
        }

        continue;
      }

      if (entry.isFile() && isSourceFile(entry.name)) {
        files.push(path);
      }
    }
  }

  return files;
}

async function collectOptionalRoot(root) {
  try {
    return await collectDirectory(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }

    throw error;
  }
}

export async function collectFiles(roots = DEFAULT_ROOTS, projectRoot = PROJECT_ROOT) {
  const groups = await Promise.all(
    roots.map((root) => collectOptionalRoot(resolve(projectRoot, root))),
  );

  return [...new Set(groups.flat())].sort();
}

/**
 * Validate execution options before starting subprocesses.
 */
function validateOptions({ concurrency, timeoutMs }) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    throw new Error('Invalid syntax check concurrency');
  }

  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    throw new Error('Invalid syntax check timeout');
  }
}

/**
 * Check a file using the current Node.js runtime.
 * Does not execute the source file.
 */
export async function checkFile(
  file,
  { timeoutMs = DEFAULTS.timeoutMs, execute = execFileAsync } = {},
) {
  try {
    await execute(process.execPath, ['--check', file], {
      timeout: timeoutMs,
      maxBuffer: DEFAULTS.maxBuffer,
      windowsHide: true,
    });

    return {
      file,
      success: true,
    };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { signal?: string; stderr?: string | Buffer };
    return {
      file,
      success: false,
      code: failure.code ?? null,
      signal: failure.signal ?? null,
      output:
        String(failure.stderr ?? '').trim() || failure.message || 'Unknown syntax check failure',
    };
  }
}

/**
 * Bounded worker pool.
 *
 * Workers share a synchronous cursor and write results
 * to their original positions for deterministic output.
 */
async function runWorkers(files, worker, concurrency) {
  const results = new Array(files.length);
  let cursor = 0;

  async function consume() {
    while (cursor < files.length) {
      const index = cursor++;

      results[index] = await worker(files[index]);
    }
  }

  const workerCount = Math.min(concurrency, files.length);

  await Promise.all(Array.from({ length: workerCount }, consume));

  return results;
}

/**
 * Public syntax validation API.
 *
 * Supports dependency injection for testing.
 */
export async function checkSyntax({
  roots = DEFAULT_ROOTS,
  projectRoot = PROJECT_ROOT,
  concurrency = DEFAULTS.concurrency,
  timeoutMs = DEFAULTS.timeoutMs,
  execute = execFileAsync,
} = {}) {
  validateOptions({ concurrency, timeoutMs });

  const started = performance.now();
  const files = await collectFiles(roots, projectRoot);

  if (files.length === 0) {
    throw new Error('No JavaScript source files found');
  }

  const results = await runWorkers(
    files,
    (file) => checkFile(file, { timeoutMs, execute }),
    concurrency,
  );

  const failures = results.filter((result) => !result.success);

  return {
    success: failures.length === 0,
    checkedCount: files.length,
    passedCount: files.length - failures.length,
    failedCount: failures.length,
    concurrency: Math.min(concurrency, files.length),
    durationMs: Number((performance.now() - started).toFixed(2)),
    failures,
  };
}

/**
 * CLI presentation.
 */
function printReport(report) {
  for (const failure of report.failures) {
    console.error(`\nSyntax check failed: ${failure.file}`);

    if (failure.signal) {
      console.error(`Signal: ${failure.signal}`);
    }

    console.error(failure.output);
  }

  if (report.success) {
    console.log(`Syntax checks passed (${report.checkedCount} files).`);
  } else {
    console.error(`Syntax checks failed (${report.failedCount}/${report.checkedCount} files).`);
  }

  console.log(`Duration: ${report.durationMs}ms | Workers: ${report.concurrency}`);
}

async function runCli() {
  try {
    const report = await checkSyntax();

    printReport(report);

    if (!report.success) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(
      `Syntax validation error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}
