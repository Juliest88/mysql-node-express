import { createLogger, format, transports } from 'winston';

/**
 * @typedef {object} AppLoggerOptions
 * @property {string} [level]
 * @property {string} [nodeEnv]
 */

const { combine, timestamp, errors, json, colorize, printf } = format;

const devFormat = combine(
  colorize(),
  timestamp({ format: 'HH:mm:ss' }),
  errors({ stack: true }),
  printf(({ level, message, timestamp: time, stack, ...meta }) => {
    const extra = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
    return `${time} ${level}: ${stack ?? message}${extra}`;
  }),
);

const prodFormat = combine(timestamp(), errors({ stack: true }), json());

/**
 * Creates an environment-aware Winston application logger.
 *
 * @param {AppLoggerOptions} [options]
 * @returns {import('winston').Logger}
 */
export function createAppLogger({
  level = process.env.LOG_LEVEL ?? 'info',
  nodeEnv = process.env.NODE_ENV ?? 'production',
} = {}) {
  const isDev = nodeEnv === 'development';
  const isTest = nodeEnv === 'test';

  return createLogger({
    level,
    silent: isTest,
    format: isDev ? devFormat : prodFormat,
    transports: [new transports.Console()],
  });
}

export default createAppLogger();
