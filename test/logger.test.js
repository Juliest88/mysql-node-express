import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createAppLogger } from '../src/utils/logger.utils.js';

const RENDERED_MESSAGE = Symbol.for('message');
const LEVEL_SYMBOL = Symbol.for('level');

const transformInfo = (logger, info) =>
  logger.format.transform(
    { level: 'info', [LEVEL_SYMBOL]: 'info', ...info },
    logger.format.options,
  );

test('development logger formats messages, metadata and stack traces', (t) => {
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

test('test logger is silent and production logger emits JSON', (t) => {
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
