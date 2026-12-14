import { sql, type SqlStatement } from '../../../shared/db/sql.ts';
import { readCount } from '../../../shared/utils/database-results.ts';
import type { UserId } from '../services/user.types.ts';
import type { QueryFn } from './user.repository.types.ts';

type AdminAuditEvent = 'admin.user.updated' | 'admin.user.deleted';
type AuditEvent = AdminAuditEvent | 'user.password.changed';

type AdminAudit = {
  actorId: UserId | undefined;
  targetId: UserId;
  event: AdminAuditEvent;
  fields: () => readonly string[];
  requestId: string | undefined;
};

export async function recordAudit(
  query: QueryFn,
  actorId: UserId,
  targetId: UserId,
  event: AuditEvent,
  fields: readonly string[],
  requestId?: string,
): Promise<void> {
  await query(sql`INSERT INTO audit_events (actor_id, target_id, event_type, changed_fields, request_id)
    VALUES (${actorId}, ${targetId}, ${event}, ${JSON.stringify(fields)}, ${requestId ?? null})`);
}

/** Audits changed rows using the same transaction query; field names are computed only when needed. */
export async function mutateWithAdminAudit(
  query: QueryFn,
  statement: SqlStatement,
  { actorId, targetId, event, fields, requestId }: AdminAudit,
): Promise<boolean> {
  const changed = readCount(await query(statement), 'affectedRows') > 0;
  if (changed && actorId !== undefined) {
    await recordAudit(query, actorId, targetId, event, fields(), requestId);
  }
  return changed;
}
