import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { loadConfig } from '../src/config/index.js';

const BASE_ENV = Object.freeze({
  SECRET_JWT: 'a'.repeat(48),
  DB_HOST: '127.0.0.1',
  DB_USER: 'app_user',
  DB_DATABASE: 'test_db',
});

const METRICS_TOKEN = 'a'.repeat(64);
const CERTIFICATE = 'fixture certificate';
const DB_PASSWORD = 'test-db-password';

function createConfig(overrides = {}, options = {}) {
  return loadConfig({ ...BASE_ENV, ...overrides }, options);
}

function createCertificate(t) {
  const directory = mkdtempSync(join(tmpdir(), 'mysql-config-'));

  t.after(() => {
    rmSync(directory, {
      recursive: true,
      force: true,
    });
  });

  const certificate = join(directory, 'ca.pem');

  writeFileSync(certificate, CERTIFICATE);

  return certificate;
}

function createProductionConfig(overrides = {}) {
  return createConfig(
    {
      NODE_ENV: 'production',
      DB_PASSWORD,
      DB_TLS_CA: 'fixture-ca.pem',
      ...overrides,
    },
    {
      readFile: () => CERTIFICATE,
    },
  );
}

describe('Configuration defaults', () => {
  test('loads default application configuration', () => {
    const config = createConfig();

    assert.equal(config.port, 3331);
    assert.equal(config.requestLimit, 100);
    assert.equal(config.bcryptRounds, 12);
    assert.equal(config.enableDocs, true);
    assert.equal(config.metricsToken, undefined);
    assert.equal(config.trustProxy, false);
    assert.deepEqual(config.corsOrigins, []);
  });

  test('loads default database configuration', () => {
    const { db } = createConfig();

    assert.equal(db.host, BASE_ENV.DB_HOST);
    assert.equal(db.user, BASE_ENV.DB_USER);
    assert.equal(db.database, BASE_ENV.DB_DATABASE);
    assert.equal(db.port, 3306);
    assert.equal(db.password, '');
    assert.equal(db.connectionLimit, 10);
    assert.equal(db.queueLimit, 100);
    assert.equal(db.connectTimeout, 10_000);
    assert.equal(db.waitForConnections, true);
    assert.equal(db.ssl, undefined);
    assert.equal(db.serverPublicKey, undefined);
  });

  test('loads default JWT configuration', () => {
    const { jwt, dbOperationTimeoutMs } = createConfig();

    assert.equal(dbOperationTimeoutMs, 5_000);

    assert.equal(jwt.secret, BASE_ENV.SECRET_JWT);
    assert.equal(jwt.algorithm, 'HS256');
    assert.equal(jwt.expiresIn, '24h');
  });

  test('freezes configuration and nested objects', () => {
    const config = createProductionConfig();

    for (const value of [config, config.db, config.db.ssl, config.jwt, config.corsOrigins]) {
      assert.ok(Object.isFrozen(value));
    }
  });

  test('applies defaults for empty optional variables', () => {
    const config = createConfig({
      PORT: '',
      JWT_ALGORITHM: '',
      JWT_EXPIRES_IN: '',
      CORS_ORIGINS: '',
    });

    assert.equal(config.port, 3331);
    assert.equal(config.jwt.algorithm, 'HS256');
    assert.equal(config.jwt.expiresIn, '24h');
    assert.deepEqual(config.corsOrigins, []);
  });
});

describe('Environment validation', () => {
  test('rejects unsupported environments', () => {
    assert.throws(() => createConfig({ NODE_ENV: 'invalid' }), /Invalid NODE_ENV/);
  });

  test('supports development and test environments', () => {
    for (const environment of ['development', 'test']) {
      const config = createConfig({
        NODE_ENV: environment,
      });

      assert.equal(config.enableDocs, true);
    }
  });

  test('rejects missing or empty required variables', () => {
    for (const key of ['DB_HOST', 'DB_USER', 'DB_DATABASE', 'SECRET_JWT']) {
      for (const value of [undefined, '', ' ']) {
        assert.throws(() => createConfig({ [key]: value }), new RegExp(`Missing or empty.*${key}`));
      }
    }
  });

  test('rejects invalid numeric configuration', () => {
    const cases = [
      ['PORT', '0'],
      ['PORT', '65536'],
      ['PORT', '1.5'],
      ['PORT', '1e3'],
      ['PORT', '0xFF'],
      ['PORT', 'invalid'],
      ['DB_PORT', '0'],
      ['DB_CONN_LIMIT', '101'],
      ['DB_QUEUE_LIMIT', '0'],
      ['DB_CONNECT_TIMEOUT_MS', '120001'],
      ['REQUEST_LIMIT', '0'],
      ['REQUEST_LIMIT', '1000001'],
      ['BCRYPT_ROUNDS', '9'],
      ['BCRYPT_ROUNDS', '15'],
    ];

    for (const [key, value] of cases) {
      assert.throws(() => createConfig({ [key]: value }), new RegExp(`Invalid ${key}`));
    }
  });

  test('accepts valid numeric overrides', () => {
    const config = createConfig({
      PORT: '8080',
      DB_PORT: '3307',
      DB_CONN_LIMIT: '20',
      DB_QUEUE_LIMIT: '200',
      DB_CONNECT_TIMEOUT_MS: '5000',
      REQUEST_LIMIT: '500',
      BCRYPT_ROUNDS: '10',
    });

    assert.equal(config.port, 8080);
    assert.equal(config.db.port, 3307);
    assert.equal(config.db.connectionLimit, 20);
    assert.equal(config.db.queueLimit, 200);
    assert.equal(config.db.connectTimeout, 5000);
    assert.equal(config.requestLimit, 500);
    assert.equal(config.bcryptRounds, 10);
  });
});

describe('JWT configuration', () => {
  test('rejects unsupported JWT algorithms', () => {
    assert.throws(() => createConfig({ JWT_ALGORITHM: 'none' }), /Invalid JWT_ALGORITHM/);
  });

  test('enforces minimum secret size for each algorithm', () => {
    const algorithms = [
      ['HS256', 32],
      ['HS384', 48],
      ['HS512', 64],
    ];

    for (const [algorithm, minBytes] of algorithms) {
      assert.throws(
        () =>
          createConfig({
            JWT_ALGORITHM: algorithm,
            SECRET_JWT: 'a'.repeat(minBytes - 1),
          }),
        new RegExp(`${minBytes} bytes`),
      );

      const { jwt } = createConfig({
        JWT_ALGORITHM: algorithm,
        SECRET_JWT: 'a'.repeat(minBytes),
      });

      assert.equal(jwt.algorithm, algorithm);
    }
  });

  test('measures JWT secret length in bytes', () => {
    const secret = 'é'.repeat(16);

    const { jwt } = createConfig({
      SECRET_JWT: secret,
    });

    assert.equal(jwt.secret, secret);
    assert.equal(Buffer.byteLength(jwt.secret), 32);
  });

  test('preserves secret whitespace without modifying credentials', () => {
    const secret = ` ${BASE_ENV.SECRET_JWT} `;

    const { jwt } = createConfig({
      SECRET_JWT: secret,
    });

    assert.equal(jwt.secret, secret);
  });

  test('accepts supported JWT expiration units', () => {
    for (const expiresIn of ['30s', '15m', '24h', '7d']) {
      const { jwt } = createConfig({
        JWT_EXPIRES_IN: expiresIn,
      });

      assert.equal(jwt.expiresIn, expiresIn);
    }
  });

  test('rejects invalid or ambiguous JWT expiration', () => {
    for (const expiresIn of ['1000', '0h', '-1h', '1.5h', '10x', '999999999999999999999999d']) {
      assert.throws(
        () =>
          createConfig({
            JWT_EXPIRES_IN: expiresIn,
          }),
        /positive duration/,
      );
    }
  });
});

describe('Database credentials', () => {
  test('preserves the configured database password', () => {
    const password = ' test-password ';

    const { db } = createConfig({
      DB_PASSWORD: password,
    });

    assert.equal(db.password, password);
  });

  test('production requires a database password', () => {
    for (const password of [undefined, '', ' ']) {
      assert.throws(
        () =>
          createProductionConfig({
            DB_PASSWORD: password,
          }),
        /Missing or empty.*DB_PASSWORD/,
      );
    }
  });

  test('accepts explicitly configured production credentials', () => {
    const { db } = createProductionConfig();

    assert.equal(db.password, DB_PASSWORD);
  });
});

describe('Database transport security', () => {
  test('requires TLS CA in production', () => {
    assert.throws(
      () =>
        createConfig({
          NODE_ENV: 'production',
          DB_PASSWORD,
        }),
      /DB_TLS_CA/,
    );
  });

  test('loads TLS CA without disabling verification', (t) => {
    const certificate = createCertificate(t);

    const config = createConfig({
      NODE_ENV: 'production',
      DB_PASSWORD,
      DB_TLS_CA: certificate,
    });

    assert.deepEqual(config.db.ssl, {
      ca: CERTIFICATE,
      rejectUnauthorized: true,
      verifyIdentity: true,
    });

    assert.equal(config.enableDocs, false);
  });

  test('prioritizes TLS over the legacy public key', (t) => {
    const certificate = createCertificate(t);

    const { db } = createConfig({
      DB_TLS_CA: certificate,
      DB_SERVER_PUBLIC_KEY: certificate,
    });

    assert.ok(db.ssl);
    assert.equal(db.serverPublicKey, undefined);
  });

  test('loads the legacy server public key in development', (t) => {
    const certificate = createCertificate(t);

    const { db } = createConfig({
      DB_SERVER_PUBLIC_KEY: certificate,
    });

    assert.equal(db.serverPublicKey, CERTIFICATE);
    assert.equal(db.ssl, undefined);
  });

  test('rejects unreadable certificate files', () => {
    assert.throws(
      () =>
        createConfig(
          { DB_TLS_CA: 'missing.pem' },
          {
            readFile: () => {
              throw new Error('File not found');
            },
          },
        ),
      /Unable to read DB_TLS_CA/,
    );
  });

  test('rejects unreadable server public keys', () => {
    assert.throws(
      () =>
        createConfig(
          { DB_SERVER_PUBLIC_KEY: 'missing.pem' },
          {
            readFile: () => {
              throw new Error('File not found');
            },
          },
        ),
      /Unable to read DB_SERVER_PUBLIC_KEY/,
    );
  });

  test('rejects empty or invalid certificate contents', () => {
    for (const content of ['', ' ', null]) {
      assert.throws(
        () =>
          createConfig(
            { DB_TLS_CA: 'fixture.pem' },
            {
              readFile: () => content,
            },
          ),
        /DB_TLS_CA must not be empty/,
      );
    }
  });
});

describe('CORS configuration', () => {
  test('parses, trims and deduplicates origins', () => {
    const { corsOrigins } = createConfig({
      CORS_ORIGINS: [
        ' https://example.com ',
        '',
        'https://other.example.com',
        'https://example.com',
      ].join(','),
    });

    assert.deepEqual(corsOrigins, ['https://example.com', 'https://other.example.com']);
  });

  test('accepts HTTP origins with explicit ports', () => {
    const { corsOrigins } = createConfig({
      CORS_ORIGINS: 'http://localhost:3000',
    });

    assert.deepEqual(corsOrigins, ['http://localhost:3000']);
  });

  test('rejects malformed origins', () => {
    assert.throws(
      () =>
        createConfig({
          CORS_ORIGINS: 'not-a-url',
        }),
      /invalid URL/,
    );
  });

  test('rejects unsupported protocols and non-origin URLs', () => {
    for (const origin of [
      'ftp://example.com',
      'https://example.com/path',
      'https://example.com?query=value',
      'https://example.com#fragment',
      'https://user:password@example.com',
    ]) {
      assert.throws(() => createConfig({ CORS_ORIGINS: origin }), /HTTP or HTTPS origins/);
    }
  });
});

describe('Metrics configuration', () => {
  test('disables metrics authentication without a token', () => {
    for (const token of [undefined, '']) {
      const config = createConfig({
        METRICS_TOKEN: token,
      });

      assert.equal(config.metricsToken, undefined);
    }
  });

  test('accepts a valid metrics token', () => {
    const config = createConfig({
      METRICS_TOKEN,
    });

    assert.equal(config.metricsToken, METRICS_TOKEN);
  });

  test('rejects short or unsafe metrics tokens', () => {
    for (const token of ['short-token', ' '.repeat(32), `${METRICS_TOKEN}!`, `${METRICS_TOKEN} `]) {
      assert.throws(() => createConfig({ METRICS_TOKEN: token }), /METRICS_TOKEN must be URL-safe/);
    }
  });
});

test('Redis configuration is optional and requires a valid URL and production TLS', () => {
  assert.equal(createConfig().redisUrl, undefined);
  assert.equal(
    createConfig({ REDIS_URL: 'redis://localhost:6379' }).redisUrl,
    'redis://localhost:6379',
  );
  assert.throws(() => createConfig({ REDIS_URL: 'invalid' }), /REDIS_URL/);
  assert.throws(() => createConfig({ REDIS_URL: 'https://localhost' }), /REDIS_URL/);
  assert.throws(() => createConfig({ REDIS_URL: 'redis:///0' }), /REDIS_URL/);
  assert.throws(() => createProductionConfig({ REDIS_URL: 'redis://localhost' }), /rediss/);
  assert.equal(
    createProductionConfig({ REDIS_URL: 'rediss://localhost' }).redisUrl,
    'rediss://localhost',
  );
});

test('trusted proxy configuration accepts only explicit IPs or bounded CIDRs', () => {
  const config = createConfig({
    TRUST_PROXY_CIDRS: '192.0.2.5, 192.0.2.0/24, 2001:db8::/48, 192.0.2.5',
  });
  assert.deepEqual(config.trustProxy, ['192.0.2.5', '192.0.2.0/24', '2001:db8::/48']);
  assert.ok(Object.isFrozen(config.trustProxy));

  for (const value of [
    'true',
    '1',
    'loopback',
    '0.0.0.0/0',
    '::/0',
    '192.0.2.0/33',
    '2001:db8::/129',
    '192.0.2.0/24/1',
  ]) {
    assert.throws(() => createConfig({ TRUST_PROXY_CIDRS: value }), /TRUST_PROXY_CIDRS/);
  }
});
