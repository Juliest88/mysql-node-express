import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  assertStatement,
  sql,
  sqlIdentifier,
  sqlList,
  type SqlStatement,
} from '../src/shared/db/sql.ts';

test('SQL fragments and all supported values preserve placeholder order', () => {
  const attack = "' OR 1=1 --";
  const date = new Date('2026-01-01');
  const buffer = Buffer.from('fixture');
  const result = sql`SELECT ${sqlList([sqlIdentifier('first_name'), sqlIdentifier('id')])} FROM user WHERE id = ${7} AND first_name = ${attack} AND ${true} AND ${null} AND ${date} AND ${buffer}`;
  assertStatement(result);
  assert.equal(
    result.text,
    'SELECT first_name, id FROM user WHERE id = ? AND first_name = ? AND ? AND ? AND ? AND ?',
  );
  assert.deepEqual(result.values, [7, attack, true, null, date, buffer]);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.values));
  assert.throws(() => Object.assign(result, { text: 'changed' }), TypeError);
});

test('rejects raw SQL, lookalike objects, invalid identifiers and unsupported parameter types', () => {
  assert.throws(() => assertStatement('SELECT 1'), /Untrusted SQL statement/);
  const fake = { text: 'SELECT 1', values: [] } as unknown as SqlStatement;
  assert.throws(() => assertStatement(fake), /Untrusted SQL statement/);
  assert.throws(() => sql`SELECT ${fake}`, /Invalid SQL parameter/);
  assert.throws(() => sqlList([fake]), /Untrusted SQL statement/);
  assert.throws(() => sqlList([]), /Empty SQL list/);
  assert.throws(() => sqlIdentifier('id = role'), /Invalid SQL identifier/);
  assert.throws(() => sqlIdentifier(123 as unknown as string), /Invalid SQL identifier/);
  assert.throws(() => sql(['SELECT 1'] as unknown as TemplateStringsArray), /tagged template/);
  assert.throws(
    () => sql(Object.freeze(['SELECT 1']) as unknown as TemplateStringsArray),
    /tagged template/,
  );
  const unfrozenRaw = Object.freeze(Object.assign(['SELECT 1'], { raw: ['SELECT 1'] }));
  assert.throws(() => sql(unfrozenRaw as unknown as TemplateStringsArray), /tagged template/);
  const mismatch = Object.freeze(Object.assign(['SELECT 1'], { raw: Object.freeze(['SELECT 1']) }));
  assert.throws(() => sql(mismatch as unknown as TemplateStringsArray, 1), /tagged template/);
  const invalidCooked = Object.freeze(
    Object.assign([undefined], { raw: Object.freeze(['invalid']) }),
  );
  assert.throws(() => sql(invalidCooked as unknown as TemplateStringsArray), /tagged template/);
});
