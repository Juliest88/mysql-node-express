import type { QueryResult } from 'mysql2/promise';

import { isRecord } from '../utils/database-results.ts';
import { DB_SCHEMA_NOT_READY, unavailable } from './database-errors.ts';
import { sql, type SqlStatement } from './sql.ts';

const SCHEMA_PROBE = sql`SELECT user.id, user.username, user.password, user.first_name, user.last_name,
    user.email, user.role, user.age, user.created_at, user.updated_at, user.auth_version,
    refresh_tokens.token_hash, refresh_tokens.family_id, refresh_tokens.user_id,
    refresh_tokens.auth_version, refresh_tokens.expires_at, refresh_tokens.used,
    audit_events.id, audit_events.actor_id, audit_events.target_id, audit_events.event_type,
    audit_events.changed_fields, audit_events.request_id, audit_events.created_at
   FROM user CROSS JOIN refresh_tokens CROSS JOIN audit_events LIMIT 0`;

const ROLE_SCHEMA_PROBE = sql`
  SELECT 1 AS ready
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = 'role'
    AND BINARY COLUMN_TYPE = 'enum(''Admin'',''Member'')'
    AND BINARY COLUMN_DEFAULT = 'Member'
    AND IS_NULLABLE = 'NO'
`;

export async function assertSchemaReady(
  query: (statement: SqlStatement) => Promise<QueryResult>,
): Promise<void> {
  await query(SCHEMA_PROBE);
  const rows = await query(ROLE_SCHEMA_PROBE);
  if (!Array.isArray(rows) || rows.length !== 1 || !isRecord(rows[0]) || rows[0].ready !== 1) {
    throw unavailable(DB_SCHEMA_NOT_READY, 'Database schema is not ready; run make migrate');
  }
}
