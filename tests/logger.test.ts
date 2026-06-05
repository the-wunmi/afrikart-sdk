import { describe, expect, test } from "bun:test";

import { createLogger, type LogLevel, resolveLogLevel } from "../src/logger.ts";

function capture(level: LogLevel) {
  const lines: string[] = [];
  const logger = createLogger({
    level,
    pretty: false,
    write: (l) => lines.push(l),
    now: () => new Date("2026-06-05T00:00:00.000Z"),
  });
  return { logger, lines };
}

describe("resolveLogLevel", () => {
  test("AFRIKART_LOG_LEVEL wins", () => {
    expect(resolveLogLevel({ AFRIKART_LOG_LEVEL: "warn" } as NodeJS.ProcessEnv)).toBe("warn");
  });
  test("NODE_DEBUG=afrikart enables debug (util.debuglog convention)", () => {
    expect(resolveLogLevel({ NODE_DEBUG: "afrikart" } as NodeJS.ProcessEnv)).toBe("debug");
  });
  test("DEBUG=* enables debug", () => {
    expect(resolveLogLevel({ DEBUG: "*" } as NodeJS.ProcessEnv)).toBe("debug");
  });
  test("NODE_DEBUG for an unrelated module does not enable debug", () => {
    expect(resolveLogLevel({ NODE_DEBUG: "http,net" } as NodeJS.ProcessEnv)).toBe("silent");
  });
  test("silent by default", () => {
    expect(resolveLogLevel({} as NodeJS.ProcessEnv)).toBe("silent");
  });
});

describe("level filtering", () => {
  test("silent emits nothing", () => {
    const { logger, lines } = capture("silent");
    logger.error("nope");
    expect(lines).toHaveLength(0);
  });
  test("info suppresses debug but emits warn", () => {
    const { logger, lines } = capture("info");
    logger.debug("hidden");
    logger.warn("shown");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).msg).toBe("shown");
  });
  test("debug emits everything", () => {
    const { logger, lines } = capture("debug");
    logger.debug("a");
    logger.info("b");
    logger.warn("c");
    logger.error("d");
    expect(lines).toHaveLength(4);
  });
});

describe("structured output + redaction", () => {
  test("emits one JSON object per line with level/ts/msg", () => {
    const { logger, lines } = capture("debug");
    logger.info("hello", { method: "GET", path: "/wallets" });
    const rec = JSON.parse(lines[0]!);
    expect(rec).toMatchObject({ level: "info", msg: "hello", method: "GET", path: "/wallets" });
    expect(rec.ts).toBe("2026-06-05T00:00:00.000Z");
  });
  test("redacts credential-shaped fields", () => {
    const { logger, lines } = capture("debug");
    logger.info("auth", { apiKey: "sk_test_supersecretvalue", signature: "deadbeefcafef00d" });
    const rec = JSON.parse(lines[0]!);
    expect(rec.apiKey).not.toContain("supersecret");
    expect(rec.signature).not.toBe("deadbeefcafef00d");
  });
  test("child logger merges base fields", () => {
    const { logger, lines } = capture("debug");
    logger.child({ component: "x" }).info("y");
    expect(JSON.parse(lines[0]!).component).toBe("x");
  });
});
