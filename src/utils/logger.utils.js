import { createLogger, format, transports } from 'winston';
export default createLogger({ level: process.env.LOG_LEVEL ?? 'info', format: format.combine(format.timestamp(), format.json()), transports: [new transports.Console()] });
