export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

export interface LogFields {
  [key: string]: unknown;
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(base: LogFields): Logger;
  readonly level: LogLevel;
}

const WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

const isLogLevel = (v: string | undefined): v is LogLevel =>
  v === "debug" || v === "info" || v === "warn" || v === "error" || v === "silent";

export function resolveLogLevel(env: NodeJS.ProcessEnv = process.env): LogLevel {
  const explicit = env.AFRIKART_LOG_LEVEL?.toLowerCase();
  if (isLogLevel(explicit)) return explicit;

  // util.debuglog / debug-style activation: NODE_DEBUG=afrikart or DEBUG=afrikart|*
  const flags = `${env.NODE_DEBUG ?? ""} ${env.DEBUG ?? ""}`.toLowerCase();
  if (/(^|[\s,])(afrikart|\*)([\s,]|$)/.test(flags)) return "debug";

  return "silent";
}

const SECRET_KEY = /(key|secret|token|authorization|password|signature)/i;

/** Mask anything that looks like a credential before it reaches a log sink. */
function redact(fields: LogFields): LogFields {
  let out: LogFields | undefined;
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === "string" && SECRET_KEY.test(k) && v.length > 0) {
      out ??= { ...fields };
      out[k] = v.length <= 8 ? "***" : `${v.slice(0, 4)}…***`;
    }
  }
  return out ?? fields;
}

const COLORS: Record<LogLevel, string> = {
  debug: "\x1b[90m",
  info: "\x1b[36m",
  warn: "\x1b[33m",
  error: "\x1b[31m",
  silent: "",
};
const RESET = "\x1b[0m";

export interface LoggerOptions {
  /** Defaults to env resolution (silent unless opted in). */
  level?: LogLevel;
  /** Fields merged into every line. */
  base?: LogFields;
  /** Colourised output; defaults to true on a TTY. */
  pretty?: boolean;
  write?: (line: string) => void;
  now?: () => Date;
}

export function createLogger(opts: LoggerOptions = {}): Logger {
  const level = opts.level ?? resolveLogLevel();
  const threshold = WEIGHT[level];
  const base = opts.base ?? {};
  const pretty = opts.pretty ?? Boolean((process.stderr as { isTTY?: boolean })?.isTTY);
  const write = opts.write ?? ((line: string) => process.stderr.write(line + "\n"));
  const now = opts.now ?? (() => new Date());

  const log = (lvl: Exclude<LogLevel, "silent">) => (msg: string, fields: LogFields = {}) => {
    if (WEIGHT[lvl] < threshold) return;
    const ts = now().toISOString();
    const merged = redact({ ...base, ...fields });
    if (pretty) {
      const tail = Object.keys(merged).length ? " " + JSON.stringify(merged) : "";
      write(`${COLORS[lvl]}${ts} ${lvl.toUpperCase().padEnd(5)}${RESET} ${msg}${tail}`);
    } else {
      write(JSON.stringify({ level: lvl, ts, msg, ...merged }));
    }
  };

  const logger: Logger = {
    level,
    debug: log("debug"),
    info: log("info"),
    warn: log("warn"),
    error: log("error"),
    child: (childBase: LogFields) => createLogger({ ...opts, level, base: { ...base, ...childBase } }),
  };
  return logger;
}

export const noopLogger: Logger = {
  level: "silent",
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return noopLogger;
  },
};
