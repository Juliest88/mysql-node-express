import { randomBytes } from 'node:crypto';

import bcrypt from 'bcrypt';
import type { JwtPayload } from 'jsonwebtoken';
import jwt from 'jsonwebtoken';

import { DEFAULT_JWT_AUDIENCE, DEFAULT_JWT_ISSUER } from '../../../config/index.ts';
import type { PasswordHasher } from '../../../shared/ports/password-hasher.ports.ts';
import type { TokenSigner, TokenVerifier } from '../services/auth.ports.ts';
import type { TokenClaims } from '../services/auth.types.ts';
import type { JwtOptions } from './auth.adapters.types.ts';

/** Preserve bcryptjs's byte encoding for isolated UTF-16 surrogates. */
function passwordBytes(password: string): string | Buffer {
  if (password.isWellFormed()) return password;

  const chunks: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < password.length; i++) {
    const unit = password.charCodeAt(i);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    const next = password.charCodeAt(i + 1);
    if (unit <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      i++;
      continue;
    }

    chunks.push(
      Buffer.from(password.slice(start, i)),
      Buffer.from([0xe0 | (unit >> 12), 0x80 | ((unit >> 6) & 0x3f), 0x80 | (unit & 0x3f)]),
    );
    start = i + 1;
  }
  chunks.push(Buffer.from(password.slice(start)));
  return Buffer.concat(chunks);
}

/**
 * Creates a bcrypt password hashing and password comparison service.
 */
export async function createPasswordService(rounds: number): Promise<PasswordHasher> {
  // Compared against when there is no stored hash, to keep login timing uniform.
  const dummyHash = await bcrypt.hash(randomBytes(32).toString('hex'), rounds);

  return {
    hash: (password: string): Promise<string> => bcrypt.hash(passwordBytes(password), rounds),

    compare: (password: string, hash: string | undefined): Promise<boolean> =>
      bcrypt.compare(passwordBytes(password), hash ?? dummyHash),
  };
}

function canonicalSubject(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;

  const subject = String(value);
  if (!/^[1-9]\d*$/.test(subject) || !Number.isSafeInteger(Number(subject))) return undefined;

  return subject;
}

function matchesIdentityAliases(payload: JwtPayload, subject: string): boolean {
  return [payload.user_id, payload.id].every(
    (alias: unknown) => alias === undefined || canonicalSubject(alias) === subject,
  );
}

function isAuthVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function legacySubject(payload: JwtPayload): unknown {
  if (Object.hasOwn(payload, 'sub')) return payload.sub;
  return payload.user_id ?? payload.id;
}

function tokenSubject(payload: JwtPayload, legacy: boolean): string | undefined {
  if (legacy) return canonicalSubject(legacySubject(payload));
  if (typeof payload.sub !== 'string') return undefined;
  return canonicalSubject(payload.sub);
}

function validateIdentity(payload: JwtPayload, legacy: boolean): TokenClaims {
  const subject = tokenSubject(payload, legacy);
  const version: unknown = legacy && payload.av === undefined ? 1 : payload.av;
  if (!subject || !matchesIdentityAliases(payload, subject) || !isAuthVersion(version)) {
    throw new jwt.JsonWebTokenError('Invalid token identity');
  }

  return { sub: subject, av: version, user_id: subject };
}

/**
 * Creates the access-token adapter. Legacy tokens are admitted only when both
 * scope claims are absent, and only before the explicitly configured deadline.
 */
export function createTokenService({
  secret,
  algorithm,
  expiresIn,
  issuer = DEFAULT_JWT_ISSUER,
  audience = DEFAULT_JWT_AUDIENCE,
  legacyAcceptUntil,
}: JwtOptions): TokenSigner & TokenVerifier {
  return {
    sign(id: number, authVersion = 1): string {
      const subject = String(id);
      return jwt.sign({ sub: subject, user_id: subject, av: authVersion }, secret, {
        algorithm,
        expiresIn,
        issuer,
        audience,
      });
    },

    verify(token: string): TokenClaims {
      const payload = jwt.verify(token, secret, { algorithms: [algorithm] });
      if (typeof payload === 'string' || !Number.isSafeInteger(payload.exp)) {
        throw new jwt.JsonWebTokenError('Invalid token payload');
      }

      if (payload.iss === issuer && payload.aud === audience) {
        return validateIdentity(payload, false);
      }
      if (Object.hasOwn(payload, 'iss') || Object.hasOwn(payload, 'aud')) {
        throw new jwt.JsonWebTokenError('Invalid token issuer or audience');
      }
      if (legacyAcceptUntil === undefined || Date.now() >= legacyAcceptUntil) {
        throw new jwt.JsonWebTokenError('Legacy token acceptance has ended');
      }

      return validateIdentity(payload, true);
    },
  };
}
