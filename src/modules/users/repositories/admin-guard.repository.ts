import { sql } from '../../../shared/db/sql.ts';
import { DomainError } from '../../../shared/models/domain-error.ts';
import { isRecord, readRows } from '../../../shared/utils/database-results.ts';
import { isUserRole, USER_ROLE } from '../constants/user-role.constants.ts';
import type { UserId } from '../services/user.types.ts';
import type { QueryFn, UserDatabase } from './user.repository.types.ts';

type AdminGuard = {
  targetId: UserId;
  actorId: UserId | undefined;
  protectLastAdmin: boolean;
};

async function lockAdministrators(query: QueryFn, targetId: UserId) {
  return readRows(
    await query(
      sql`SELECT id = ${targetId} AS is_target FROM user WHERE role = ${USER_ROLE.ADMIN} ORDER BY id LIMIT 2 FOR UPDATE`,
    ),
    (row): row is { is_target: number } =>
      isRecord(row) && (row.is_target === 0 || row.is_target === 1),
  );
}

async function assertActorIsAdmin(query: QueryFn, actorId: UserId): Promise<void> {
  const [actor] = readRows(
    await query(sql`SELECT role FROM user WHERE id = ${actorId} FOR UPDATE`),
    (row): row is { role: typeof USER_ROLE.ADMIN | typeof USER_ROLE.MEMBER } =>
      isRecord(row) && isUserRole(row.role),
  );
  if (actor?.role !== USER_ROLE.ADMIN) {
    throw new DomainError('ADMIN_REQUIRED', 'Forbidden');
  }
}

/** Runs a mutation only after checking administrator invariants in the same transaction. */
export function withAdminGuard(
  database: UserDatabase,
  { targetId, actorId, protectLastAdmin }: AdminGuard,
  mutate: (query: QueryFn) => Promise<boolean>,
): Promise<boolean> {
  return database.withTransaction(async ({ query }) => {
    // A locking read observes committed changes even with REPEATABLE READ. Taking
    // admin locks in ID order via the role index, before touching the target, serializes removals.
    const administrators = await lockAdministrators(query, targetId);
    if (actorId !== undefined) await assertActorIsAdmin(query, actorId);
    if (protectLastAdmin && administrators.length === 1 && administrators[0]?.is_target === 1) {
      throw new DomainError('LAST_ADMIN', 'Cannot remove the last administrator');
    }
    return mutate(query);
  });
}
