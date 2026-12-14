import assert from 'node:assert/strict';
import { test } from 'node:test';

import jwt from 'jsonwebtoken';

import {
  createPasswordService,
  createTokenService,
} from '../src/modules/auth/infrastructure/auth.adapters.ts';

const SECRET = 'jwt-test-secret-material'.repeat(3);
const CONFIG = {
  secret: SECRET,
  algorithm: 'HS256',
  expiresIn: '15m',
  issuer: 'https://auth.example.test/',
  audience: 'urn:example:api',
} as const;

function signFixture(payload: Record<string, unknown>): string {
  return jwt.sign(payload, SECRET, { algorithm: CONFIG.algorithm, expiresIn: CONFIG.expiresIn });
}

function signScopedFixture(identity: Record<string, unknown>): string {
  return signFixture({ iss: CONFIG.issuer, aud: CONFIG.audience, ...identity });
}

test('access tokens are scoped, versioned and retain the documented client identity alias', async () => {
  const adapter = createTokenService(CONFIG);
  const token = await adapter.sign(42);
  const decoded = jwt.decode(token);
  assert.ok(typeof decoded === 'object' && decoded !== null);
  assert.equal(decoded.iss, CONFIG.issuer);
  assert.equal(decoded.aud, CONFIG.audience);
  assert.deepEqual(await adapter.verify(token), { sub: '42', av: 1, user_id: '42' });
});

test('wrong issuer, wrong audience and partially scoped tokens are rejected during rollout', () => {
  const adapter = createTokenService({ ...CONFIG, legacyAcceptUntil: Date.now() + 60_000 });
  for (const claims of [
    { iss: 'https://other.example.test/', aud: CONFIG.audience },
    { iss: CONFIG.issuer, aud: 'urn:other:api' },
    { iss: CONFIG.issuer },
    { aud: CONFIG.audience },
  ]) {
    assert.throws(() => adapter.verify(signFixture({ sub: '42', av: 1, ...claims })), {
      name: 'JsonWebTokenError',
      message: 'Invalid token issuer or audience',
    });
  }
});

test('scoped tokens must have a canonical sub, a valid av, and consistent aliases', () => {
  const adapter = createTokenService(CONFIG);
  for (const identity of [
    { av: 1 },
    { sub: 42, av: 1 },
    { sub: '01', av: 1 },
    { sub: '9007199254740992', av: 1 },
    { sub: '42', user_id: '43', av: 1 },
    { sub: '42', id: {}, av: 1 },
    { sub: '42' },
    { sub: '42', av: 0 },
    { sub: '42', av: 1.5 },
    { sub: '42', av: '1' },
  ]) {
    assert.throws(() => adapter.verify(signScopedFixture(identity)), /Invalid token identity/);
  }
});

test('legacy tokens normalize aliases and old auth versions only before the cutoff', async (t) => {
  const issuedAt = Date.now();
  const cutoff = issuedAt + 60_000;
  const clock = t.mock.method(Date, 'now', () => issuedAt);
  const adapter = createTokenService({ ...CONFIG, legacyAcceptUntil: cutoff });

  for (const identity of [{ user_id: 42 }, { id: '42' }, { sub: '42', user_id: '42' }]) {
    assert.deepEqual(await adapter.verify(signFixture(identity)), {
      sub: '42',
      av: 1,
      user_id: '42',
    });
  }
  assert.deepEqual(await adapter.verify(signFixture({ sub: '42', av: 7 })), {
    sub: '42',
    av: 7,
    user_id: '42',
  });
  assert.throws(
    () => adapter.verify(signFixture({ id: 42, user_id: 43 })),
    /Invalid token identity/,
  );
  assert.throws(
    () => adapter.verify(signFixture({ sub: null, user_id: 42 })),
    /Invalid token identity/,
  );

  const legacy = signFixture({ id: 42 });
  assert.throws(
    () => createTokenService(CONFIG).verify(legacy),
    /Legacy token acceptance has ended/,
  );

  clock.mock.mockImplementation(() => cutoff);
  assert.throws(() => adapter.verify(legacy), /Legacy token acceptance has ended/);
  assert.deepEqual(await adapter.verify(signScopedFixture({ sub: '42', av: 1 })), {
    sub: '42',
    av: 1,
    user_id: '42',
  });
});

test('only expiring verified JWT objects are accepted even with a legacy deadline', () => {
  const adapter = createTokenService({ ...CONFIG, legacyAcceptUntil: Date.now() + 60_000 });
  const tokenWithoutExpiry = jwt.sign({ sub: '42', av: 1 }, SECRET, { algorithm: 'HS256' });
  const stringPayload = jwt.sign('fixture', SECRET, { algorithm: 'HS256' });
  assert.throws(() => adapter.verify(tokenWithoutExpiry), /Invalid token payload/);
  assert.throws(() => adapter.verify(stringPayload), /Invalid token payload/);
});

test('password adapter verifies existing bcryptjs hashes and preserves byte semantics', async () => {
  const adapter = await createPasswordService(4);
  const fixtures = [
    {
      password: 'legacy-password-123',
      hash: '$2b$04$h/7HzNoK03Bg3BEM4H/9.OTLUA1y6sqBSaybS4mDjbn6Dl1PVVwVe',
    },
    {
      password: 'שלום-🔒-legacy-password',
      hash: '$2b$04$xKRyG3fyDxcMxuNZA1fyCO5wc/VEpIvtMicqUKmc8lvJ8UL1C1TI.',
    },
    {
      password: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaé',
      hash: '$2b$04$wJK3/O5/SU6ap/TKccjvL.ma24GeLpP23Qc5AWVjGzdN7TiTZk.tu',
    },
  ];
  fixtures.push(
    {
      password: 'validpass🔒\ud800Xabcd',
      hash: '$2b$04$abcdefghijklmnopqrstuufh53EixEQ4vnJ39SeSI3n2hHQ37PWuG',
    },
    {
      password: 'validpass\ud800Xabcd',
      hash: '$2b$04$abcdefghijklmnopqrstuuWs2LsU.IVbEENCm60ZjQ1wJgWu3PprS',
    },
    {
      password: 'validpass\udc00Xabcd',
      hash: '$2b$04$abcdefghijklmnopqrstuuWqZeh6NeaxDrIhWJD7xlf0KG0ofEa7O',
    },
    {
      password: 'validpass\ud800',
      hash: '$2b$04$abcdefghijklmnopqrstuumk.I46ppWS2APT.nh5cL2Dbzm6BZuE2',
    },
    {
      password: 'validpass\ud800\ud800Xabcd',
      hash: '$2b$04$abcdefghijklmnopqrstuuO6k2..8QjuKHrJR.1VP7TAhago.yYOS',
    },
    {
      password: `${'a'.repeat(70)}\ud800X`,
      hash: '$2b$04$abcdefghijklmnopqrstuunlArcknqTknpJkJlSe2A1Ml4CrbB3Im',
    },
  );
  for (const { password, hash } of fixtures) {
    assert.equal(await adapter.compare(password, hash), true);
    assert.equal(await adapter.compare('incorrect-password', hash), false);
    const replacement = await adapter.hash(password);
    assert.equal(await adapter.compare(password, replacement), true);
  }
  assert.equal(await adapter.compare('incorrect-password', undefined), false);
  const loneHash = await adapter.hash('validpass\ud800Xabcd');
  assert.equal(await adapter.compare('validpass\ufffdXabcd', loneHash), false);
});
