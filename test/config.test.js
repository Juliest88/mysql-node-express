import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config/index.js';

const env = {
  SECRET_JWT: 'a'.repeat(48),
  DB_HOST: '127.0.0.1',
  DB_USER: 'app_user',
  DB_DATABASE: 'test_db',
};

test('configuration validates defaults and freezes configuration', () => {
  const config = loadConfig(env);
  assert.equal(config.port, 3331);
  assert.equal(config.db.port, 3306);
  assert.equal(config.jwt.algorithm, 'HS256');
  assert.ok(Object.isFrozen(config.db));
});

test('configuration rejects missing or invalid security settings', () => {
  assert.throws(() => loadConfig({ ...env, SECRET_JWT: 'short' }), /32 bytes/);
  assert.throws(() => loadConfig({ ...env, PORT: '0' }), /Invalid PORT/);
  assert.throws(() => loadConfig({ ...env, JWT_ALGORITHM: 'none' }), /Invalid JWT_ALGORITHM/);
  assert.throws(() => loadConfig({ ...env, NODE_ENV: 'production' }), /DB_TLS_CA/);
});

test('configuration rejects ambiguous JWT expiry and invalid request limits', () => {
  assert.throws(() => loadConfig({ ...env, JWT_EXPIRES_IN: '1000' }), /positive duration/);
  assert.throws(() => loadConfig({ ...env, REQUEST_LIMIT: '0' }), /REQUEST_LIMIT/);
});
