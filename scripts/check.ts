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

type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; windowsHide: boolean },
) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;

interface SyntaxCheckSuccess {
  file: string;
  success: true;
}

interface SyntaxCheckFailure {
  file: string;
  success: false;
  code: string | number | null;
  signal: string | null;
  output: string;
}

type SyntaxCheckResult = SyntaxCheckSuccess | SyntaxCheckFailure;

interface CheckFileOptions {
  timeoutMs?: number;
  execute?: ExecFileFn;
}

interface CheckSyntaxOptions {
  roots?: readonly string[];
  projectRoot?: string;
  concurrency?: number;
  timeoutMs?: number;
  execute?: ExecFileFn;
}

interface SyntaxCheckReport {
  success: boolean;
  checkedCount: number;
  passedCount: number;
  failedCount: number;
  concurrency: number;
  durationMs: number;
  failures: SyntaxCheckFailure[];
}

function isSourceFile(name: string): boolean {
  return SOURCE_EXTENSIONS.has(extname(name));
}

function shouldSkipDirectory(name: string): boolean {
  return name.startsWith('.') || IGNORED_DIRECTORIES.has(name);
}

/**
 * Discover source files without traversing ignored directories
 * or symbolic links.
 */
async function collectDirectory(root: string): Promise<string[]> {
  const files: string[] = [];
  const pending: string[] = [root];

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

async function collectOptionalRoot(root: string): Promise<string[]> {
  try {
    return await collectDirectory(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }

    throw error;
  }
}

export async function collectFiles(
  roots: readonly string[] = DEFAULT_ROOTS,
  projectRoot: string = PROJECT_ROOT,
): Promise<string[]> {
  const groups = await Promise.all(
    roots.map((root) => collectOptionalRoot(resolve(projectRoot, root))),
  );

  return [...new Set(groups.flat())].sort();
}

/**
 * Validate execution options before starting subprocesses.
 */
function validateOptions({
  concurrency,
  timeoutMs,
}: {
  concurrency: number;
  timeoutMs: number;
}): void {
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
  file: string,
  {
    timeoutMs = DEFAULTS.timeoutMs,
    execute = execFileAsync as unknown as ExecFileFn,
  }: CheckFileOptions = {},
): Promise<SyntaxCheckResult> {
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
    const failure = error as NodeJS.ErrnoException & {
      signal?: string | null;
      stderr?: string | Buffer;
    };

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
async function runWorkers<TItem, TResult>(
  items: readonly TItem[],
  worker: (item: TItem) => Promise<TResult>,
  concurrency: number,
): Promise<TResult[]> {
  const results = new Array<TResult>(items.length);
  const pending = items.entries();

  async function consume(): Promise<void> {
    for (let next = pending.next(); !next.done; next = pending.next()) {
      const [index, item] = next.value;
      results[index] = await worker(item);
    }
  }

  const workerCount = Math.min(concurrency, items.length);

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
  execute = execFileAsync as unknown as ExecFileFn,
}: CheckSyntaxOptions = {}): Promise<SyntaxCheckReport> {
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

  const failures = results.filter((result): result is SyntaxCheckFailure => !result.success);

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
function printReport(report: SyntaxCheckReport): void {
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

async function runCli(): Promise<void> {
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
