import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createAppLogger } from '../src/utils/logger.utils.js';

const renderedMessage = Symbol.for('message');
const levelSymbol = Symbol.for('level');

test('development logger formats messages, metadata and stack traces', (t) => {
  const logger = createAppLogger({ nodeEnv: 'development', level: 'debug' });
  t.after(() => logger.close());
  const transform = (info) =>
    logger.format.transform(
      { level: 'info', [levelSymbol]: 'info', ...info },
      logger.format.options,
    )[renderedMessage];
  assert.match(transform({ message: 'plain' }), /plain/);
  assert.match(transform({ message: 'metadata', requestId: 'fixture' }), /"requestId":"fixture"/);
  assert.match(transform({ message: 'failure', stack: 'fixture stack' }), /fixture stack/);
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
  const info = production.format.transform(
    { level: 'info', [levelSymbol]: 'info', message: 'fixture' },
    production.format.options,
  );
  assert.equal(JSON.parse(info[renderedMessage]).message, 'fixture');
});
