import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

mkdirSync('coverage', { recursive: true });
const result = spawnSync(
  process.execPath,
  [
    '--test',
    '--experimental-test-coverage',
    '--test-coverage-include=src/**/*.js',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter=lcov',
    '--test-reporter-destination=coverage/lcov.info',
    'test/*.test.js',
  ],
  { stdio: 'inherit' },
);
process.exitCode = result.status ?? 1;
