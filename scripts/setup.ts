import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));

const REQUIRED_SECRET_KEYS = Object.freeze(['DB_PASSWORD', 'DB_ROOT_PASSWORD', 'SECRET_JWT']);

const DEFAULTS = Object.freeze({
  secretBytes: 48,
  fileMode: 0o600,
  envFile: '.env',
  templateFile: '.env.example',
});

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET_PATTERN = /^[a-f0-9]{96}$/;

/**
 * File system safety.
 */

function readOptionalFile(path) {
  let stats;

  try {
    stats = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }

  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`Expected a regular file: ${path}`);
  }

  return readFileSync(path, 'utf8');
}

function readTemplate(path) {
  const source = readOptionalFile(path);

  if (source === undefined) {
    throw new Error(`Missing environment template: ${path}`);
  }

  const defaults = parseEnv(source);

  if (Object.keys(defaults).length === 0) {
    throw new Error('Environment template is empty');
  }

  return defaults;
}

/**
 * Atomic file replacement.
 *
 * Prevent partially written environment files.
 */

function atomicWrite(path, content) {
  const temporaryPath = join(dirname(path), `.env-${randomBytes(12).toString('hex')}.tmp`);

  try {
    writeFileSync(temporaryPath, content, {
      encoding: 'utf8',
      mode: DEFAULTS.fileMode,
      flag: 'wx',
    });

    chmodSync(temporaryPath, DEFAULTS.fileMode);
    renameSync(temporaryPath, path);
  } catch (error) {
    try {
      rmSync(temporaryPath, { force: true });
    } catch {
      // Preserve the original write error.
    }

    throw error;
  }
}

/**
 * Git safety.
 */

function runGit(projectRoot, args) {
  const result = spawnSync('git', args, {
    cwd: projectRoot,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
  });

  if (result.error || result.signal) {
    throw new Error('Unable to perform Git safety checks');
  }

  return result;
}

function assertNotTracked(projectRoot) {
  const result = runGit(projectRoot, ['ls-files', '--', DEFAULTS.envFile]);

  if (result.status !== 0) {
    throw new Error('Unable to inspect tracked Git files');
  }

  if (result.stdout.trim()) {
    throw new Error('.env is tracked by Git. Remove it from tracking and review exposed secrets.');
  }
}

function assertIgnored(projectRoot) {
  const result = runGit(projectRoot, ['check-ignore', '--quiet', '--', DEFAULTS.envFile]);

  if (result.status !== 0) {
    throw new Error('Add .env to .gitignore before generating local secrets');
  }
}

function validateGitSafety(projectRoot) {
  assertNotTracked(projectRoot);
  assertIgnored(projectRoot);
}

/**
 * Secret generation.
 */

function generateSecret(bytes) {
  return randomBytes(bytes).toString('hex');
}

function createSecret(secretGenerator) {
  const secret = secretGenerator(DEFAULTS.secretBytes);

  if (typeof secret !== 'string' || !SECRET_PATTERN.test(secret)) {
    throw new Error('Generated secret has an invalid format');
  }

  return secret;
}

function validateExistingSecret(key, value) {
  if (!value || !value.trim()) {
    throw new Error(`Existing ${key} is empty; configure it without rotating existing credentials`);
  }
}

/**
 * Environment serialization.
 *
 * Verify every serialized value using Node's native parser.
 * Never silently change a value from the template.
 */

export function formatEnvEntry(key, value) {
  if (!ENV_KEY_PATTERN.test(key)) {
    throw new Error(`Invalid environment variable name: ${key}`);
  }

  const candidates = [value, `"${value}"`, `'${value}'`, `\`${value}\``];

  for (const candidate of candidates) {
    const entry = `${key}=${candidate}`;
    const parsed = parseEnv(entry);

    if (Object.keys(parsed).length === 1 && parsed[key] === value) {
      return entry;
    }
  }

  throw new Error(`Unable to serialize environment variable safely: ${key}`);
}

/**
 * Environment merge policies.
 */

function isRequiredSecret(key) {
  return REQUIRED_SECRET_KEYS.includes(key);
}

function resolveDefaultValue(key, value, secretGenerator) {
  return isRequiredSecret(key) ? createSecret(secretGenerator) : value;
}

function validateExistingValues(existing) {
  for (const key of REQUIRED_SECRET_KEYS) {
    if (Object.hasOwn(existing, key)) {
      validateExistingSecret(key, existing[key]);
    }
  }
}

function validateRequiredDefaults(defaults) {
  for (const key of REQUIRED_SECRET_KEYS) {
    if (!Object.hasOwn(defaults, key)) {
      throw new Error(`Missing required environment key in template: ${key}`);
    }
  }
}

/**
 * Build additions without mutating existing configuration.
 */

export function buildAdditions(existing, defaults, secretGenerator = generateSecret) {
  validateRequiredDefaults(defaults);
  validateExistingValues(existing);

  const additions = new Map();

  for (const [key, value] of Object.entries(defaults)) {
    if (Object.hasOwn(existing, key)) continue;

    additions.set(key, resolveDefaultValue(key, value, secretGenerator));
  }

  return additions;
}

/**
 * Preserve the original environment file contents.
 */

function mergeEnvironment(source, additions) {
  if (additions.size === 0) {
    return source;
  }

  const separator = source.length === 0 || source.endsWith('\n') ? '' : '\n';

  const entries = [...additions].map(([key, value]) => formatEnvEntry(key, value));

  return `${source}${separator}${entries.join('\n')}\n`;
}

/**
 * Validate the complete merged document before writing.
 */

function validateMergedEnvironment(
  source: string,
  existing: NodeJS.Dict<string>,
  additions: ReadonlyMap<string, string>,
) {
  const actual = parseEnv(source);

  const expected = new Map([...Object.entries(existing), ...additions]);

  if (Object.keys(actual).length !== expected.size) {
    throw new Error('Environment merge changed the number of keys');
  }

  for (const [key, value] of expected) {
    if (actual[key] !== value) {
      throw new Error(`Environment merge changed an existing value: ${key}`);
    }
  }
}

/**
 * Public setup orchestrator.
 *
 * Dependencies can be injected for isolated unit tests.
 */

export function setupLocalEnv({
  projectRoot = PROJECT_ROOT,
  secretGenerator = generateSecret,
  gitValidator = validateGitSafety,
} = {}) {
  const root = resolve(projectRoot);

  const envPath = join(root, DEFAULTS.envFile);
  const templatePath = join(root, DEFAULTS.templateFile);

  const defaults = readTemplate(templatePath);
  const existingSource = readOptionalFile(envPath);

  const created = existingSource === undefined;
  const source = existingSource ?? '';

  const existing = parseEnv(source);

  gitValidator(root);

  const additions = buildAdditions(existing, defaults, secretGenerator);

  const updated = created || additions.size > 0;

  if (updated) {
    const merged = mergeEnvironment(source, additions);

    validateMergedEnvironment(merged, existing, additions);

    atomicWrite(envPath, merged);
  } else {
    chmodSync(envPath, DEFAULTS.fileMode);
  }

  const addedKeys = [...additions.keys()];

  return {
    success: true,
    created,
    updated,
    addedKeys,
    addedCount: addedKeys.length,
    preservedCount: Object.keys(existing).length,
    generatedSecretKeys: addedKeys.filter(isRequiredSecret),
  };
}

/**
 * CLI presentation.
 *
 * Only key names are printed, never secret values.
 */

function printReport(report) {
  console.log('Local environment prepared.');

  console.table({
    'Environment created': report.created,
    'Environment updated': report.updated,
    'Added keys': report.addedCount,
    'Preserved keys': report.preservedCount,
    'Generated secrets': report.generatedSecretKeys.length,
  });

  if (report.addedKeys.length > 0) {
    console.log('\nAdded environment variables:');

    for (const key of report.addedKeys) {
      console.log(`  - ${key}`);
    }
  }

  console.log('\nExisting values preserved.');
}

function runCli() {
  try {
    const report = setupLocalEnv();

    printReport(report);
  } catch (error) {
    console.error(
      `Environment setup failed: ${error instanceof Error ? error.message : String(error)}`,
    );

    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
