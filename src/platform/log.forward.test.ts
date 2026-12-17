// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "./commands";
import { FRONTEND_LOG_FLUSH_INTERVAL_MS } from "./frontendLogConstants";
import type { FrontendLogEntry } from "./frontendLogForwarder";

const invokeCommand = vi.fn((_cmd: string, _args?: unknown) => Promise.resolve());

vi.mock("./invoke", () => ({
  invokeCommand: (cmd: string, args?: unknown) => invokeCommand(cmd, args),
}));

type HostWindow = Window & { __TAURI_INTERNALS__?: unknown };

async function loadLogger() {
  vi.resetModules();
  return (await import("./log")).logger;
}

function forwardedEntries(): FrontendLogEntry[] {
  return invokeCommand.mock.calls
    .filter(([cmd]) => cmd === CMD.APP_FRONTEND_LOG)
    .flatMap(([, args]) => (args as { entries: FrontendLogEntry[] }).entries);
}

beforeEach(() => {
  vi.useFakeTimers();
  invokeCommand.mockReset();
  invokeCommand.mockImplementation(() => Promise.resolve());
  (window as HostWindow).__TAURI_INTERNALS__ = {};
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  delete (window as HostWindow).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("logger → host.log 转发", () => {
  it("只转发 warn / error，info 与 debug 不转发", async () => {
    const logger = await loadLogger();
    logger.debug("d");
    logger.info("i");
    logger.warn("[withdraw] rollback failed", { threadId: "t1" });
    logger.error("boom", new Error("bad"));
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS);

    expect(forwardedEntries()).toEqual([
      { level: "warn", message: '[withdraw] rollback failed {"threadId":"t1"}', count: 1 },
      { level: "error", message: 'boom {"name":"Error","message":"bad"}', count: 1 },
    ]);
  });

  it("转发内容已脱敏", async () => {
    const logger = await loadLogger();
    logger.error("Bearer abcdefghijkl alice@example.com", { apiKey: "sk-live" });
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS);

    const [entry] = forwardedEntries();
    expect(entry.message).not.toContain("abcdefghijkl");
    expect(entry.message).not.toContain("alice@example.com");
    expect(entry.message).not.toContain("sk-live");
    expect(entry.message).toContain("[REDACTED]");
  });

  it("页面卸载时立即冲刷", async () => {
    const logger = await loadLogger();
    logger.warn("before close");
    expect(forwardedEntries()).toHaveLength(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(forwardedEntries()).toEqual([{ level: "warn", message: "before close", count: 1 }]);
  });

  it("转发失败不会再经 logger 记录，也不抛出", async () => {
    invokeCommand.mockImplementation(() => Promise.reject(new Error("host down")));
    const logger = await loadLogger();
    logger.error("x");
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS * 10);

    expect(invokeCommand).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it("没有宿主时不转发", async () => {
    delete (window as HostWindow).__TAURI_INTERNALS__;
    const logger = await loadLogger();
    logger.error("x");
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS);
    expect(invokeCommand).not.toHaveBeenCalled();
  });
});
