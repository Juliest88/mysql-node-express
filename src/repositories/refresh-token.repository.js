/** @typedef {ReturnType<typeof import('../db/index.js').createDatabase>} Database */

/**
 * @typedef {object} RefreshRow
 * @property {number} user_id
 * @property {number} auth_version
 * @property {Buffer} family_id
 * @property {number} used
 */

/**
 * @template T
 * @param {unknown} result
 * @returns {T | undefined}
 */
function first(result) {
  return /** @type {T[]} */ (result)[0];
}

const REMOVE_FAMILY = 'DELETE FROM refresh_tokens WHERE family_id = ?';

/** @param {Pick<Database, 'query' | 'withTransaction'>} database */
export function createRefreshTokenRepository(database) {
  return {
    /**
     * @param {{ hash: Buffer, family: Buffer, userId: number, authVersion: number, lifetimeSeconds: number }} session
     */
    async issue({ hash, family, userId, authVersion, lifetimeSeconds }) {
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

    /**
     * @param {Buffer} hash
     * @param {Buffer} replacementHash
     */
    async rotate(hash, replacementHash) {
      const owner = /** @type {{ user_id: number } | undefined} */ (
        first(
          await database.query('SELECT user_id FROM refresh_tokens WHERE token_hash = ?', [hash]),
        )
      );
      if (!owner) return null;

      return database.withTransaction(async ({ query }) => {
        // Serialize rotations for this account and check the current credential version.
        const user = /** @type {{ auth_version: number } | undefined} */ (
          first(
            await query('SELECT auth_version FROM user WHERE id = ? FOR UPDATE', [owner.user_id]),
          )
        );
        if (!user) return null;

        const row = /** @type {RefreshRow | undefined} */ (
          first(
            await query(
              `SELECT user_id, auth_version, family_id, used FROM refresh_tokens
             WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP(6) FOR UPDATE`,
              [hash],
            ),
          )
        );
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
