import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const path = '.env';
if (!existsSync(path)) throw new Error('Run make setup first');
const source = readFileSync(path, 'utf8');
const env = parseEnv(source);
const port = Number(env.PORT || 3331);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
const token = env.METRICS_TOKEN || randomBytes(32).toString('hex');
if (!/^[A-Za-z0-9._~-]{32,}$/.test(token))
  throw new Error('Use a URL-safe METRICS_TOKEN with at least 32 characters');
if (!env.METRICS_TOKEN) {
  const lines = source
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:export\s+)?METRICS_TOKEN\s*=/.test(line));
  writeFileSync(path, `${lines.join('\n').trimEnd()}\nMETRICS_TOKEN=${token}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}
mkdirSync('.local', { recursive: true, mode: 0o700 });
chmodSync('.local', 0o700);
// Non-root Docker containers read these bind mounts; private parent directory protects host access.
writeFileSync('.local/metrics-token', token, { mode: 0o644 });
chmodSync('.local/metrics-token', 0o644);
if (!existsSync('.local/grafana-password'))
  writeFileSync('.local/grafana-password', randomBytes(24).toString('hex'), {
    mode: 0o644,
    flag: 'wx',
  });
writeFileSync(
  '.local/prometheus.yml',
  `global:\n  scrape_interval: 15s\nscrape_configs:\n  - job_name: mysql-node-express\n    metrics_path: /metrics\n    authorization:\n      type: Bearer\n      credentials_file: /run/secrets/metrics-token\n    static_configs:\n      - targets: ['host.docker.internal:${port}']\n`,
);
console.log(
  'Local monitoring prepared. Restart the API if its metrics token changed. Grafana login: admin; password stored in .local/grafana-password.',
);
