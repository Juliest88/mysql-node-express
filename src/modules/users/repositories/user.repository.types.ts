import type { SqlStatement } from '../../../shared/db/sql.ts';

export type QueryFn = (statement: SqlStatement) => Promise<unknown>;

export type UserDatabase = {
  query: QueryFn;
  withTransaction: <T>(work: (transaction: { query: QueryFn }) => Promise<T>) => Promise<T>;
};
