import type { createDatabase } from '../../../shared/db/index.ts';
import { InfrastructureError } from '../../../shared/errors/infrastructure-error.ts';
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

import { sql } from '../../../shared/db/sql.ts';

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
        sql`DELETE FROM refresh_tokens WHERE user_id = ${userId} AND expires_at <= UTC_TIMESTAMP(6)`,
      );
      await database.query(
        sql`INSERT INTO refresh_tokens (token_hash, family_id, user_id, auth_version, expires_at)
         VALUES (${hash}, ${family}, ${userId}, ${authVersion}, TIMESTAMPADD(SECOND, ${lifetimeSeconds}, UTC_TIMESTAMP(6)))`,
      );
    },

    async revoke(hash: Buffer): Promise<void> {
      const owner = first(
        await database.query(sql`SELECT user_id FROM refresh_tokens WHERE token_hash = ${hash}`),
        ownerRow,
      );
      if (!owner) return;

      // Serialize with rotation, so a racing refresh cannot resurrect the family.
      const revokeFamily = () =>
        database.withTransaction(async ({ query }) => {
          const user = first(
            await query(sql`SELECT id FROM user WHERE id = ${owner.user_id} FOR UPDATE`),
            userRow,
          );
          if (!user) return;
          const session = first(
            await query(
              sql`SELECT family_id FROM refresh_tokens WHERE token_hash = ${hash} FOR UPDATE`,
            ),
            familyRow,
          );
          if (session)
            await query(sql`DELETE FROM refresh_tokens WHERE family_id = ${session.family_id}`);
        });
      try {
        await revokeFamily();
      } catch (error) {
        // Logout is idempotent; replay only revocation, never token issuance.
        if (
          !(error instanceof InfrastructureError) ||
          !['DB_COMMAND_TIMEOUT', 'DB_UNAVAILABLE', 'DB_DEADLOCK', 'DB_ACQUIRE_TIMEOUT'].includes(
            error.code,
          )
        )
          throw error;
        await revokeFamily();
      }
    },

    async rotate(hash: Buffer, replacementHash: Buffer) {
      const owner = first(
        await database.query(sql`SELECT user_id FROM refresh_tokens WHERE token_hash = ${hash}`),
        ownerRow,
      );
      if (!owner) return null;

      let rejectedFamily: Buffer | undefined;
      try {
        return await database.withTransaction(async ({ query }) => {
          // Serialize rotations for this account and check the current credential version.
          const user = first(
            await query(sql`SELECT auth_version FROM user WHERE id = ${owner.user_id} FOR UPDATE`),
            versionRow,
          );
          if (!user) return null;

          const row = first(
            await query(
              sql`SELECT user_id, auth_version, family_id, used FROM refresh_tokens
             WHERE token_hash = ${hash} AND expires_at > UTC_TIMESTAMP(6) FOR UPDATE`,
            ),
            refreshRow,
          );
          if (!row) return null;

          if (row.used || row.auth_version !== user.auth_version) {
            // Keep the observed family identity for bounded revocation recovery.
            rejectedFamily = row.family_id;
            // Commit the deletion before reporting rejection. Throwing here rolls it back.
            await query(sql`DELETE FROM refresh_tokens WHERE family_id = ${row.family_id}`);
            return null;
          }

          // Rotation keeps the original family deadline; recheck it at insertion time.
          const inserted = await query(
            sql`INSERT INTO refresh_tokens (token_hash, family_id, user_id, auth_version, expires_at)
           SELECT ${replacementHash}, family_id, user_id, auth_version, expires_at
           FROM refresh_tokens
           WHERE token_hash = ${hash} AND expires_at > UTC_TIMESTAMP(6)`,
          );
          if (readCount(inserted, 'affectedRows') !== 1) return null;

          await query(sql`UPDATE refresh_tokens SET used = 1 WHERE token_hash = ${hash}`);
          return { userId: row.user_id, authVersion: row.auth_version };
        });
      } catch (error) {
        // A lost COMMIT acknowledgement can leave the new token committed.
        // Reconcile only the exact replacement generated by this invocation.
        // Never rerun the write or recover a token for a separate old-token retry.
        if (
          !(error instanceof InfrastructureError) ||
          (error.code !== 'DB_COMMAND_TIMEOUT' && error.code !== 'DB_UNAVAILABLE')
        )
          throw error;
        if (rejectedFamily) {
          // A timed-out deletion or COMMIT may have rolled back. Retry only the
          // idempotent family deletion, under the same account lock as rotation.
          // Never replay rotation or issue a token after observed reuse.
          const family = rejectedFamily;
          await database.withTransaction(async ({ query }) => {
            await query(sql`SELECT id FROM user WHERE id = ${owner.user_id} FOR UPDATE`);
            await query(
              sql`DELETE FROM refresh_tokens WHERE family_id = ${family} AND user_id = ${owner.user_id}`,
            );
          });
          return null;
        }
        const recovered = await database
          .query(
            sql`
          SELECT replacement.user_id, replacement.auth_version
          FROM refresh_tokens AS replacement
          JOIN refresh_tokens AS original ON original.family_id = replacement.family_id
            AND original.user_id = replacement.user_id
            AND original.auth_version = replacement.auth_version
          JOIN user ON user.id = replacement.user_id AND user.auth_version = replacement.auth_version
          WHERE replacement.token_hash = ${replacementHash} AND original.token_hash = ${hash}
            AND original.used = 1 AND replacement.used = 0
            AND original.expires_at > UTC_TIMESTAMP(6)
            AND replacement.expires_at > UTC_TIMESTAMP(6)
        `,
          )
          .then((rows) =>
            first(
              rows,
              (row): row is { user_id: number; auth_version: number } =>
                ownerRow(row) && versionRow(row),
            ),
          )
          .catch(() => undefined);
        if (!recovered) throw error;
        return { userId: recovered.user_id, authVersion: recovered.auth_version };
      }
    },
  };
}
