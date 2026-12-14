import { isRecord } from '../utils/database-results.ts';
import { type DbConnection, queryRows } from './migrate.execute.ts';
import { sql, type SqlStatement } from './sql.ts';

async function requireSchema(
  connection: DbConnection,
  statement: SqlStatement,
  count: number,
  detail: string,
) {
  const rows = await queryRows(
    connection,
    statement,
    (row): row is { schema_ok: 1 } => isRecord(row) && row.schema_ok === 1,
  );
  if (rows.length !== count) throw new MigrationSchemaError(detail);
}

export class MigrationSchemaError extends Error {
  constructor(detail: string) {
    super(`Invalid migration schema: ${detail}`);
    this.name = 'MigrationSchemaError';
  }
}

export async function validateAuthVersion(connection: DbConnection) {
  await requireSchema(
    connection,
    sql`
    SELECT 1 AS schema_ok FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user'
      AND COLUMN_NAME = 'auth_version' AND COLUMN_TYPE = 'int unsigned'
      AND IS_NULLABLE = 'NO' AND COLUMN_DEFAULT = '1'
    /* auth_version definition */`,
    1,
    'user.auth_version must be INT UNSIGNED NOT NULL DEFAULT 1',
  );
}

export async function validateRefreshSchema(connection: DbConnection) {
  await requireSchema(
    connection,
    sql`
    SELECT 1 AS schema_ok FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'refresh_tokens' AND ENGINE = 'InnoDB'
    /* refresh engine */`,
    1,
    'refresh_tokens must use InnoDB',
  );
  await requireSchema(
    connection,
    sql`
    SELECT 1 AS schema_ok FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'refresh_tokens'
      AND IS_NULLABLE = 'NO' AND (
        (COLUMN_NAME = 'token_hash' AND COLUMN_TYPE = 'binary(32)') OR
        (COLUMN_NAME = 'family_id' AND COLUMN_TYPE = 'binary(16)') OR
        (COLUMN_NAME IN ('user_id', 'auth_version') AND COLUMN_TYPE = 'int unsigned') OR
        (COLUMN_NAME = 'expires_at' AND COLUMN_TYPE = 'datetime(6)') OR
        (COLUMN_NAME = 'used' AND COLUMN_TYPE = 'tinyint unsigned' AND COLUMN_DEFAULT = '0')
      )
    /* refresh columns */`,
    6,
    'refresh_tokens column definitions',
  );
  await requireSchema(
    connection,
    sql`
    SELECT 1 AS schema_ok FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'refresh_tokens'
      AND INDEX_NAME IN ('PRIMARY', 'ix_refresh_family', 'ix_refresh_user_expiration', 'ix_refresh_expiration')
    GROUP BY INDEX_NAME
    HAVING COUNT(*) = SUM(SUB_PART IS NULL AND COLLATION = 'A' AND INDEX_TYPE = 'BTREE' AND IS_VISIBLE = 'YES')
      AND (
        (MAX(INDEX_NAME) = 'PRIMARY' AND MAX(NON_UNIQUE) = 0 AND COUNT(*) = 1 AND GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'token_hash') OR
        (MAX(INDEX_NAME) = 'ix_refresh_family' AND MAX(NON_UNIQUE) = 1 AND COUNT(*) = 1 AND GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'family_id') OR
        (MAX(INDEX_NAME) = 'ix_refresh_user_expiration' AND MAX(NON_UNIQUE) = 1 AND COUNT(*) = 2 AND GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'user_id,expires_at') OR
        (MAX(INDEX_NAME) = 'ix_refresh_expiration' AND MAX(NON_UNIQUE) = 1 AND COUNT(*) = 1 AND GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'expires_at')
      )
    /* refresh indexes */`,
    4,
    'refresh_tokens primary key and indexes',
  );
  await requireSchema(
    connection,
    sql`
    SELECT 1 AS schema_ok FROM information_schema.REFERENTIAL_CONSTRAINTS r
    JOIN information_schema.KEY_COLUMN_USAGE k
      ON k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA AND k.TABLE_NAME = r.TABLE_NAME
      AND k.CONSTRAINT_NAME = r.CONSTRAINT_NAME
    WHERE r.CONSTRAINT_SCHEMA = DATABASE() AND r.TABLE_NAME = 'refresh_tokens'
      AND r.CONSTRAINT_NAME = 'fk_refresh_user' AND r.DELETE_RULE = 'CASCADE'
    GROUP BY r.CONSTRAINT_NAME
    HAVING COUNT(*) = 1 AND SUM(k.COLUMN_NAME = 'user_id' AND k.REFERENCED_TABLE_SCHEMA = DATABASE()
      AND k.REFERENCED_TABLE_NAME = 'user' AND k.REFERENCED_COLUMN_NAME = 'id') = 1
    /* refresh cascade */`,
    1,
    'refresh_tokens user foreign key with ON DELETE CASCADE',
  );
  await requireSchema(
    connection,
    sql`
    SELECT 1 AS schema_ok FROM information_schema.TABLE_CONSTRAINTS t
    JOIN information_schema.CHECK_CONSTRAINTS c
      ON c.CONSTRAINT_SCHEMA = t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME = t.CONSTRAINT_NAME
    WHERE t.CONSTRAINT_SCHEMA = DATABASE() AND t.TABLE_NAME = 'refresh_tokens'
      AND t.CONSTRAINT_NAME = 'ck_refresh_used' AND t.CONSTRAINT_TYPE = 'CHECK' AND t.ENFORCED = 'YES'
      AND REPLACE(REPLACE(REPLACE(REPLACE(LOWER(c.CHECK_CLAUSE), ' ', ''), CHAR(96), ''), '(', ''), ')', '') = 'usedin0,1'
    /* refresh used check */`,
    1,
    'refresh_tokens enforced used check',
  );
}

export async function validateAuditSchema(connection: DbConnection) {
  await requireSchema(
    connection,
    sql`
    SELECT 1 AS schema_ok FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_events' AND ENGINE = 'InnoDB'
    /* audit engine */`,
    1,
    'audit_events must use InnoDB',
  );
  await requireSchema(
    connection,
    sql`
    SELECT 1 AS schema_ok FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_events' AND (
      (COLUMN_NAME = 'request_id' AND COLUMN_TYPE = 'varchar(36)' AND IS_NULLABLE = 'YES') OR
      (IS_NULLABLE = 'NO' AND (
        (COLUMN_NAME = 'id' AND COLUMN_TYPE = 'bigint unsigned' AND EXTRA = 'auto_increment') OR
        (COLUMN_NAME IN ('actor_id', 'target_id') AND COLUMN_TYPE = 'int unsigned') OR
        (COLUMN_NAME = 'event_type' AND COLUMN_TYPE = 'varchar(64)') OR
        (COLUMN_NAME = 'changed_fields' AND COLUMN_TYPE = 'json') OR
        (COLUMN_NAME = 'created_at' AND COLUMN_TYPE = 'datetime(6)' AND LOWER(COLUMN_DEFAULT) = 'current_timestamp(6)')
      ))
    )
    /* audit columns */`,
    7,
    'audit_events column definitions',
  );
  await requireSchema(
    connection,
    sql`
    SELECT 1 AS schema_ok FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_events'
      AND INDEX_NAME IN ('PRIMARY', 'ix_audit_target', 'ix_audit_actor')
    GROUP BY INDEX_NAME
    HAVING COUNT(*) = SUM(SUB_PART IS NULL AND COLLATION = 'A' AND INDEX_TYPE = 'BTREE' AND IS_VISIBLE = 'YES')
      AND (
        (MAX(INDEX_NAME) = 'PRIMARY' AND MAX(NON_UNIQUE) = 0 AND COUNT(*) = 1 AND GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'id') OR
        (MAX(INDEX_NAME) = 'ix_audit_target' AND MAX(NON_UNIQUE) = 1 AND COUNT(*) = 2 AND GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'target_id,created_at') OR
        (MAX(INDEX_NAME) = 'ix_audit_actor' AND MAX(NON_UNIQUE) = 1 AND COUNT(*) = 2 AND GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'actor_id,created_at')
      )
    /* audit indexes */`,
    3,
    'audit_events primary key and indexes',
  );
}
