import { createLogger, format, transports } from "winston";

// Console logging is enough for a local tutorial.
export default createLogger({
  level: "info",
  format: format.combine(format.timestamp(), format.simple()),
  transports: [new transports.Console()],
});
