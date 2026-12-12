import type { Logger } from 'winston';
import { createLogger, format, transports } from 'winston';

interface AppLoggerOptions {
  level?: string;
  nodeEnv?: string;
}

const { combine, timestamp, errors, json, colorize, printf } = format;

const devFormat = combine(
  colorize(),
  timestamp({ format: 'HH:mm:ss' }),
  errors({ stack: true }),
  printf(({ level, message, timestamp: time, stack, ...meta }) => {
    const extra = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
    const text = typeof stack === 'string' ? stack : String(message);
    return `${time} ${level}: ${text}${extra}`;
  }),
);

const prodFormat = combine(timestamp(), errors({ stack: true }), json());

/**
 * Creates an environment-aware Winston application logger.
 */
export function createAppLogger({
  level = process.env.LOG_LEVEL ?? 'info',
  nodeEnv = process.env.NODE_ENV ?? 'production',
}: AppLoggerOptions = {}): Logger {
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
