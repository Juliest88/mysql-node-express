/**
 * Internal SQL construction guardrail. Values never become SQL syntax.
 * This is not a sandbox for malicious application code.
 */
declare const statementBrand: unique symbol;
export type SqlValue = string | number | boolean | Date | Buffer | null;
export type SqlStatement = Readonly<{
  text: string;
  values: readonly SqlValue[];
  [statementBrand]: true;
}>;

const statements = new WeakSet<object>();

function isStatement(value: unknown): value is SqlStatement {
  return typeof value === 'object' && value !== null && statements.has(value);
}

function statement(text: string, values: readonly SqlValue[]): SqlStatement {
  const result = Object.freeze({ text, values: Object.freeze([...values]) }) as SqlStatement;
  statements.add(result);
  return result;
}

export function assertStatement(value: unknown): asserts value is SqlStatement {
  if (!isStatement(value)) throw new TypeError('Untrusted SQL statement');
}

function isValue(value: unknown): value is SqlValue {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value instanceof Date ||
    Buffer.isBuffer(value)
  );
}

/** Only use as a tagged template. Interpolated values are bound, not concatenated. */
export function sql(
  strings: TemplateStringsArray,
  ...parts: (SqlValue | SqlStatement)[]
): SqlStatement {
  if (
    !Object.isFrozen(strings) ||
    !Array.isArray(strings.raw) ||
    !Object.isFrozen(strings.raw) ||
    strings.length !== parts.length + 1 ||
    strings.some((part) => typeof part !== 'string')
  ) {
    throw new TypeError('SQL must use a tagged template');
  }
  let text = strings[0]!;
  const values: SqlValue[] = [];
  for (const [index, part] of parts.entries()) {
    if (isStatement(part)) {
      text += part.text;
      values.push(...part.values);
    } else {
      if (!isValue(part)) throw new TypeError('Invalid SQL parameter');
      text += '?';
      values.push(part);
    }
    text += strings[index + 1]!;
  }
  return statement(text, values);
}

/** Accept only simple identifiers; callers must separately enforce business allowlists. */
export function sqlIdentifier(name: string): SqlStatement {
  if (typeof name !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(name))
    throw new TypeError('Invalid SQL identifier');
  return statement(name, []);
}

export function sqlList(parts: readonly SqlStatement[]): SqlStatement {
  if (parts.length === 0) throw new TypeError('Empty SQL list');
  for (const part of parts) assertStatement(part);
  return statement(
    parts.map((part) => part.text).join(', '),
    parts.flatMap((part) => part.values),
  );
}
