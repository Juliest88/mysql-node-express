import type { createDatabase } from '../../../shared/db/index.ts';
import {
  isInteger,
  isRecord,
  readCount,
  readRows,
} from '../../../shared/utils/database-results.ts';
import type { RefreshRepository } from '../services/refresh-token.ports.ts';
import type { NewRefreshSession } from '../services/refresh-token.types.ts';

type Database = ReturnType<typeof createDatabase>;

interface RefreshRow {
  user_id: number;
  auth_version: number;
  family_id: Buffer;
  used: number;
}

function first<T>(result: unknown, guard: (row: unknown) => row is T): T | undefined {
  return readRows(result, guard)[0];
}

function ownerRow(row: unknown): row is { user_id: number } {
  return isRecord(row) && isInteger(row.user_id);
}

function userRow(row: unknown): row is { id: number } {
  return isRecord(row) && isInteger(row.id);
}

function versionRow(row: unknown): row is { auth_version: number } {
  return isRecord(row) && isInteger(row.auth_version);
}

function familyRow(row: unknown): row is { family_id: Buffer } {
  return isRecord(row) && Buffer.isBuffer(row.family_id);
}

function refreshRow(row: unknown): row is RefreshRow {
  return (
    isRecord(row) &&
    (row.used === 0 || row.used === 1) &&
    ownerRow(row) &&
    versionRow(row) &&
    familyRow(row)
  );
}

const REMOVE_FAMILY = 'DELETE FROM refresh_tokens WHERE family_id = ?';

export function createRefreshTokenRepository(
  database: Pick<Database, 'query' | 'withTransaction'>,
): RefreshRepository {
  return {
    async issue({
      hash,
      family,
      userId,
      authVersion,
      lifetimeSeconds,
    }: NewRefreshSession): Promise<void> {
      await database.query(
        'DELETE FROM refresh_tokens WHERE user_id = ? AND expires_at <= UTC_TIMESTAMP(6)',
        [userId],
      );
      await database.query(
        `INSERT INTO refresh_tokens (token_hash, family_id, user_id, auth_version, expires_at)
         VALUES (?, ?, ?, ?, TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(6)))`,
        [hash, family, userId, authVersion, lifetimeSeconds],
      );
    },

    async revoke(hash: Buffer): Promise<void> {
      const owner = first(
        await database.query('SELECT user_id FROM refresh_tokens WHERE token_hash = ?', [hash]),
        ownerRow,
      );
      if (!owner) return;

      // Serialize with rotation, so a racing refresh cannot resurrect the family.
      await database.withTransaction(async ({ query }) => {
        const user = first(
          await query('SELECT id FROM user WHERE id = ? FOR UPDATE', [owner.user_id]),
          userRow,
        );
        if (!user) return;
        const session = first(
          await query('SELECT family_id FROM refresh_tokens WHERE token_hash = ? FOR UPDATE', [
            hash,
          ]),
          familyRow,
        );
        if (session) await query(REMOVE_FAMILY, [session.family_id]);
      });
    },

    async rotate(hash: Buffer, replacementHash: Buffer) {
      const owner = first(
        await database.query('SELECT user_id FROM refresh_tokens WHERE token_hash = ?', [hash]),
        ownerRow,
      );
      if (!owner) return null;

      return database.withTransaction(async ({ query }) => {
        // Serialize rotations for this account and check the current credential version.
        const user = first(
          await query('SELECT auth_version FROM user WHERE id = ? FOR UPDATE', [owner.user_id]),
          versionRow,
        );
        if (!user) return null;

        const row = first(
          await query(
            `SELECT user_id, auth_version, family_id, used FROM refresh_tokens
             WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP(6) FOR UPDATE`,
            [hash],
          ),
          refreshRow,
        );
        if (!row) return null;

        if (row.used || row.auth_version !== user.auth_version) {
          // Commit the deletion before reporting rejection. Throwing here rolls it back.
          await query(REMOVE_FAMILY, [row.family_id]);
          return null;
        }

        // Rotation keeps the original family deadline; recheck it at insertion time.
        const inserted = await query(
          `INSERT INTO refresh_tokens (token_hash, family_id, user_id, auth_version, expires_at)
           SELECT ?, family_id, user_id, auth_version, expires_at
           FROM refresh_tokens
           WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP(6)`,
          [replacementHash, hash],
        );
        if (readCount(inserted, 'affectedRows') !== 1) return null;

        await query('UPDATE refresh_tokens SET used = 1 WHERE token_hash = ?', [hash]);
        return { userId: row.user_id, authVersion: row.auth_version };
      });
    },
  };
}
