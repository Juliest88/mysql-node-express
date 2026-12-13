import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { test } from 'node:test';

import { createAppLogger } from '../src/shared/utils/logger.utils.ts';

type AppLogger = ReturnType<typeof createAppLogger>;
type LoggerInfo = Record<PropertyKey, unknown>;
type FormattedInfo = Record<PropertyKey, unknown> & { [RENDERED_MESSAGE]: string };

const RENDERED_MESSAGE = Symbol.for('message');
const LEVEL_SYMBOL = Symbol.for('level');

const transformInfo = (logger: AppLogger, info: LoggerInfo): FormattedInfo => {
  const format = logger.format as unknown as {
    transform: (entry: LoggerInfo, opts: unknown) => FormattedInfo;
    options: unknown;
  };
  return format.transform({ level: 'info', [LEVEL_SYMBOL]: 'info', ...info }, format.options);
};

test('development logger formats messages, metadata and stack traces', (t: TestContext) => {
  const logger = createAppLogger({ nodeEnv: 'development', level: 'debug' });
  t.after(() => logger.close());

  assert.match(transformInfo(logger, { message: 'plain' })[RENDERED_MESSAGE], /plain/);
  assert.match(
    transformInfo(logger, { message: 'metadata', requestId: 'fixture' })[RENDERED_MESSAGE],
    /"requestId":"fixture"/,
  );
  assert.match(
    transformInfo(logger, { message: 'failure', stack: 'fixture stack' })[RENDERED_MESSAGE],
    /fixture stack/,
  );
  assert.equal(logger.level, 'debug');
});

test('test logger is silent and production logger emits JSON', (t: TestContext) => {
  const silent = createAppLogger({ nodeEnv: 'test' });
  const production = createAppLogger({ nodeEnv: 'production' });
  t.after(() => {
    silent.close();
    production.close();
  });

  assert.equal(silent.silent, true);

  const info = transformInfo(production, { message: 'fixture' });
  assert.equal(JSON.parse(info[RENDERED_MESSAGE]).message, 'fixture');
});

test('an unset environment defaults to non-silent JSON logging even under the integration runner', (t) => {
  const previous = process.env.NODE_ENV;
  delete process.env.NODE_ENV;
  try {
    const logger = createAppLogger();
    t.after(() => logger.close());
    assert.equal(logger.silent, false);
    const output = transformInfo(logger, { message: 'ready', requestId: 'fixture' });
    assert.equal(JSON.parse(output[RENDERED_MESSAGE]).requestId, 'fixture');
  } finally {
    if (previous !== undefined) process.env.NODE_ENV = previous;
  }
});
