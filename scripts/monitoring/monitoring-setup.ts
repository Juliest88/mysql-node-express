import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

type ExpectedPathType = 'file' | 'directory';
type SecretGenerator = (bytes: number) => string;
type GitValidator = (projectRoot: string) => void;
type ParsedEnvRecord = Readonly<Record<string, string | undefined>>;

interface ResolvedTokenResult {
  token: string;
  generated: boolean;
}

interface PreparedEnvironmentResult {
  port: number;
  token: string;
  tokenUpdated: boolean;
}

interface PrepareLocalMonitoringOptions {
  projectRoot?: string;
  secretGenerator?: SecretGenerator;
  gitValidator?: GitValidator;
}

interface LocalMonitoringReport {
  success: boolean;
  port: number;
  localDir: string;
  tokenUpdated: boolean;
  metricsTokenUpdated: boolean;
  grafanaPasswordCreated: boolean;
  prometheusConfigUpdated: boolean;
  restartRequired: boolean;
}

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{32,}$/;

const DEFAULTS = Object.freeze({
  port: 3331,
  tokenBytes: 32,
  passwordBytes: 24,
  scrapeInterval: '15s',
  scrapeHost: 'host.docker.internal',
});

const PERMISSIONS = Object.freeze({
  privateFile: 0o600,
  privateDirectory: 0o700,
  containerFile: 0o644,
});

const FILES = Object.freeze({
  env: '.env',
  local: '.local',
  token: 'metrics-token',
  password: 'grafana-password',
  prometheus: 'prometheus.yml',
});

/**
 * File system safety.
 */
function assertSafePath(path: string, expectedType: ExpectedPathType): void {
  let stats;

  try {
    stats = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }

  if (stats.isSymbolicLink()) {
    throw new Error(`Symbolic links are not supported: ${path}`);
  }

  const valid = expectedType === 'directory' ? stats.isDirectory() : stats.isFile();

  if (!valid) {
    throw new Error(`Unexpected file type: ${path}`);
  }
}

function ensurePrivateDirectory(path: string): void {
  assertSafePath(path, 'directory');

  mkdirSync(path, {
    recursive: true,
    mode: PERMISSIONS.privateDirectory,
  });

  chmodSync(path, PERMISSIONS.privateDirectory);
}

function readOptionalFile(path: string): string | undefined {
  assertSafePath(path, 'file');

  if (!existsSync(path)) return undefined;

  return readFileSync(path, 'utf8');
}

/**
 * Atomic file replacement.
 *
 * Avoid leaving partially written configuration files
 * if the process fails during a write.
 */
function atomicWrite(path: string, content: string, mode: number): void {
  assertSafePath(path, 'file');

  const temporaryPath = join(dirname(path), `.monitoring-${randomBytes(12).toString('hex')}.tmp`);

  try {
    writeFileSync(temporaryPath, content, {
      encoding: 'utf8',
      mode,
      flag: 'wx',
    });

    chmodSync(temporaryPath, mode);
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

function writeIfChanged(path: string, content: string, mode: number): boolean {
  const previous = readOptionalFile(path);

  if (previous === content) {
    chmodSync(path, mode);
    return false;
  }

  atomicWrite(path, content, mode);

  return true;
}

/**
 * Git safety checks.
 */
function runGit(projectRoot: string, args: readonly string[]) {
  const result = spawnSync('git', args, {
    cwd: projectRoot,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
  });

  if (result.error) {
    throw new Error('Unable to execute Git safety checks');
  }

  if (result.signal) {
    throw new Error('Git safety check was interrupted');
  }

  return result;
}

function assertNotTracked(projectRoot: string, path: string): void {
  const result = runGit(projectRoot, ['ls-files', '--', path]);

  if (result.status !== 0) {
    throw new Error('Unable to inspect tracked Git files');
  }

  if (result.stdout.trim()) {
    throw new Error(`Sensitive files are already tracked by Git: ${path}`);
  }
}

function assertIgnored(projectRoot: string, path: string): void {
  const result = runGit(projectRoot, ['check-ignore', '--quiet', '--', path]);

  if (result.status !== 0) {
    throw new Error(`Sensitive file is not ignored by Git: ${path}`);
  }
}

function validateGitSafety(projectRoot: string): void {
  const paths = [
    FILES.env,
    `${FILES.local}/${FILES.token}`,
    `${FILES.local}/${FILES.password}`,
    `${FILES.local}/${FILES.prometheus}`,
  ];

  assertNotTracked(projectRoot, FILES.env);
  assertNotTracked(projectRoot, FILES.local);

  for (const path of paths) {
    assertIgnored(projectRoot, path);
  }
}

/**
 * Environment configuration.
 */
function resolvePort(env: ParsedEnvRecord): number {
  const port = Number(env.PORT || DEFAULTS.port);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid PORT');
  }

  return port;
}

function validateToken(token: string): string {
  if (!TOKEN_PATTERN.test(token)) {
    throw new Error('METRICS_TOKEN must be URL-safe and contain at least 32 characters');
  }

  return token;
}

function resolveToken(
  env: ParsedEnvRecord,
  generateSecretFn: SecretGenerator,
): ResolvedTokenResult {
  const existingToken = env.METRICS_TOKEN;

  if (existingToken) {
    return {
      token: validateToken(existingToken),
      generated: false,
    };
  }

  return {
    token: validateToken(generateSecretFn(DEFAULTS.tokenBytes)),
    generated: true,
  };
}

function appendMetricsToken(source: string, token: string): string {
  const separator = source.length === 0 || source.endsWith('\n') ? '' : '\n';

  return `${source}${separator}METRICS_TOKEN=${token}\n`;
}

function prepareEnvironment(
  envPath: string,
  generateSecretFn: SecretGenerator,
): PreparedEnvironmentResult {
  const source = readOptionalFile(envPath);

  if (source === undefined) {
    throw new Error('Run make setup first');
  }

  const env = parseEnv(source);
  const port = resolvePort(env);

  const { token, generated } = resolveToken(env, generateSecretFn);

  if (generated) {
    const updated = appendMetricsToken(source, token);

    if (parseEnv(updated).METRICS_TOKEN !== token) {
      throw new Error('Unable to update METRICS_TOKEN safely');
    }

    atomicWrite(envPath, updated, PERMISSIONS.privateFile);
  } else {
    chmodSync(envPath, PERMISSIONS.privateFile);
  }

  return {
    port,
    token,
    tokenUpdated: generated,
  };
}

/**
 * Secret management.
 */
function generateSecret(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

function prepareMetricsToken(path: string, token: string): boolean {
  // Write the token without a trailing newline.
  return writeIfChanged(path, token, PERMISSIONS.containerFile);
}

function prepareGrafanaPassword(path: string, secretGenerator: SecretGenerator): boolean {
  const existing = readOptionalFile(path);

  if (existing !== undefined) {
    if (!existing.trim()) {
      throw new Error('Existing Grafana password file is empty');
    }

    chmodSync(path, PERMISSIONS.containerFile);

    return false;
  }

  const password = secretGenerator(DEFAULTS.passwordBytes);

  if (!password || password.length < 32) {
    throw new Error('Generated Grafana password is invalid');
  }

  writeFileSync(path, password, {
    encoding: 'utf8',
    mode: PERMISSIONS.containerFile,
    flag: 'wx',
  });

  chmodSync(path, PERMISSIONS.containerFile);

  return true;
}

/**
 * Prometheus configuration builder.
 */
export function buildPrometheusConfig(port: number): string {
  return [
    'global:',
    `  scrape_interval: ${DEFAULTS.scrapeInterval}`,
    '',
    'scrape_configs:',
    '  - job_name: mysql-node-express',
    '    metrics_path: /metrics',
    '    authorization:',
    '      type: Bearer',
    '      credentials_file: /run/secrets/metrics-token',
    '    static_configs:',
    `      - targets: ['${DEFAULTS.scrapeHost}:${port}']`,
    '',
  ].join('\n');
}

/**
 * Monitoring setup orchestrator.
 */
export function prepareLocalMonitoring({
  projectRoot = PROJECT_ROOT,
  secretGenerator = generateSecret,
  gitValidator = validateGitSafety,
}: PrepareLocalMonitoringOptions = {}): LocalMonitoringReport {
  const root = resolve(projectRoot);

  const envPath = join(root, FILES.env);
  const localDir = join(root, FILES.local);

  // Validate all sensitive paths before modifying files.
  assertSafePath(envPath, 'file');
  assertSafePath(localDir, 'directory');

  for (const file of [FILES.token, FILES.password, FILES.prometheus]) {
    assertSafePath(join(localDir, file), 'file');
  }

  gitValidator(root);

  ensurePrivateDirectory(localDir);

  const { port, token, tokenUpdated } = prepareEnvironment(envPath, secretGenerator);

  const metricsTokenUpdated = prepareMetricsToken(join(localDir, FILES.token), token);

  const grafanaPasswordCreated = prepareGrafanaPassword(
    join(localDir, FILES.password),
    secretGenerator,
  );

  const prometheusConfigUpdated = writeIfChanged(
    join(localDir, FILES.prometheus),
    buildPrometheusConfig(port),
    PERMISSIONS.containerFile,
  );

  return {
    success: true,
    port,
    localDir,
    tokenUpdated,
    metricsTokenUpdated,
    grafanaPasswordCreated,
    prometheusConfigUpdated,
    restartRequired: tokenUpdated,
  };
}

/**
 * CLI presentation.
 */
function printReport(report: LocalMonitoringReport): void {
  console.log('Local monitoring prepared.');

  console.table({
    'API port': report.port,
    'Environment token updated': report.tokenUpdated,
    'Metrics token updated': report.metricsTokenUpdated,
    'Grafana password created': report.grafanaPasswordCreated,
    'Prometheus config updated': report.prometheusConfigUpdated,
  });

  if (report.restartRequired) {
    console.log('Restart the API to load the new METRICS_TOKEN.');
  }

  if (report.prometheusConfigUpdated || report.metricsTokenUpdated) {
    console.log('Reload or recreate Prometheus to apply the configuration.');
  }

  console.log('Grafana username: admin');
  console.log('Password file: .local/grafana-password');
}

function runCli(): void {
  try {
    const report = prepareLocalMonitoring();

    printReport(report);
  } catch (error) {
    console.error(
      `Monitoring setup failed: ${error instanceof Error ? error.message : String(error)}`,
    );

    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
