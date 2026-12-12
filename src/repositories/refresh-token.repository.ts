import type { createDatabase } from '../db/index.ts';
export type Database = ReturnType<typeof createDatabase>;

export interface RefreshRow {
  user_id: number;
  auth_version: number;
  family_id: Buffer;
  used: number;
}

function first<T>(result: unknown): T | undefined {
  return (result as T[])[0];
}

const REMOVE_FAMILY = 'DELETE FROM refresh_tokens WHERE family_id = ?';

export function createRefreshTokenRepository(
  database: Pick<Database, 'query' | 'withTransaction'>,
) {
  return {
    async issue({
      hash,
      family,
      userId,
      authVersion,
      lifetimeSeconds,
    }: {
      hash: Buffer;
      family: Buffer;
      userId: number;
      authVersion: number;
      lifetimeSeconds: number;
    }) {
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

    async rotate(hash: Buffer, replacementHash: Buffer) {
      const owner = first(
        await database.query('SELECT user_id FROM refresh_tokens WHERE token_hash = ?', [hash]),
      ) as { user_id: number } | undefined;
      if (!owner) return null;

      return database.withTransaction(async ({ query }) => {
        // Serialize rotations for this account and check the current credential version.
        const user = first(
          await query('SELECT auth_version FROM user WHERE id = ? FOR UPDATE', [owner.user_id]),
        ) as { auth_version: number } | undefined;
        if (!user) return null;

        const row = first(
          await query(
            `SELECT user_id, auth_version, family_id, used FROM refresh_tokens
             WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP(6) FOR UPDATE`,
            [hash],
          ),
        ) as RefreshRow | undefined;
        if (!row) return null;

        if (row.used || row.auth_version !== user.auth_version) {
          // Commit the deletion before reporting rejection. Throwing here rolls it back.
          await query(REMOVE_FAMILY, [row.family_id]);
          return null;
        }

        await query(
          `INSERT INTO refresh_tokens (token_hash, family_id, user_id, auth_version, expires_at)
           SELECT ?, family_id, user_id, auth_version, expires_at FROM refresh_tokens WHERE token_hash = ?`,
          [replacementHash, hash],
        );
        await query('UPDATE refresh_tokens SET used = 1 WHERE token_hash = ?', [hash]);
        return { userId: row.user_id, authVersion: row.auth_version };
      });
    },
  };
}
