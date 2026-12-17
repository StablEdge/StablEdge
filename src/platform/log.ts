import { invokeCommand } from "./invoke";
import { CMD } from "./commands";
import {
  FRONTEND_LOG_LEVEL,
  FRONTEND_LOG_UNLOAD_EVENTS,
  type FrontendLogLevel,
  type FrontendTraceLevel,
} from "./frontendLogConstants";
import {
  createFrontendLogForwarder,
  type FrontendLogEntry,
  type FrontendLogForwarder,
} from "./frontendLogForwarder";

import { redactLogValue } from "./redact";

export { redactLogValue };

function redactArgs(args: unknown[]): unknown[] {
  return args.map((arg) => redactLogValue(arg));
}

/**
 * 宿主在不在。
 *
 * 直接探全局而不复用 `invoke.ts` 的 `isTauriRuntime()`：日志是最底层设施，被几乎每个
 * 模块引用，一旦它依赖 invoke 模块的导出，任何只 mock 了部分导出的测试都会因为一条
 * `logger.warn` 而炸。
 */
function hasHost(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function formatArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === "string") return arg;
      try {
        return JSON.stringify(arg) ?? String(arg);
      } catch {
        return String(arg);
      }
    })
    .join(" ");
}

/**
 * dev 诊断桥：只转 `[api:dev]` / `[chat:trace]` 前缀的 info。
 *
 * warn / error 不再走这里——它们在所有构建里都经 `forwardToHostLog` 落盘，再桥一遍会重复。
 * 传入的 args 已经脱敏。
 */
function bridgeDevInfo(args: unknown[]) {
  if (!import.meta.env.DEV || !hasHost()) return;
  const head = args[0];
  if (
    !(typeof head === "string" && (head.startsWith("[api:dev]") || head.startsWith("[chat:trace]")))
  ) {
    return;
  }
  void invokeCommand<void>(CMD.APP_DEV_LOG, { message: formatArgs(args) }).catch(() => {});
}

/** `undefined` = 尚未探测；`null` = 没有宿主（浏览器 dev / 测试），不转发。 */
let hostForwarder: FrontendLogForwarder | null | undefined;

function getHostForwarder(): FrontendLogForwarder | null {
  if (hostForwarder !== undefined) return hostForwarder;
  if (!hasHost()) {
    hostForwarder = null;
    return null;
  }
  const forwarder = createFrontendLogForwarder({
    send: (entries: FrontendLogEntry[]) => invokeCommand<void>(CMD.APP_FRONTEND_LOG, { entries }),
  });
  for (const eventName of FRONTEND_LOG_UNLOAD_EVENTS) {
    window.addEventListener(eventName, forwarder.flushNow);
  }
  hostForwarder = forwarder;
  return forwarder;
}

/**
 * warn / error 落到宿主 host.log（行首 `[frontend]`）。
 *
 * devtools console 会被每次页面重载清空，用户报问题时宿主日志是唯一证据；发布版同样转发。
 * 批量、节流、合并与失败静默见 `frontendLogForwarder.ts`。传入的 args 已经脱敏。
 */
function forwardToHostLog(level: FrontendLogLevel, args: unknown[]) {
  getHostForwarder()?.enqueue(level, formatArgs(args));
}

export const logger = {
  debug: (...args: unknown[]) => console.debug(...redactArgs(args)),
  info: (...args: unknown[]) => {
    const redacted = redactArgs(args);
    bridgeDevInfo(redacted);
    console.info(...redacted);
  },
  warn: (...args: unknown[]) => {
    const redacted = redactArgs(args);
    forwardToHostLog(FRONTEND_LOG_LEVEL.WARN, redacted);
    console.warn(...redacted);
  },
  error: (...args: unknown[]) => {
    const redacted = redactArgs(args);
    forwardToHostLog(FRONTEND_LOG_LEVEL.ERROR, redacted);
    console.error(...redacted);
  },
  /**
   * 链路取证：按 `level`（info / debug）写 console，并经同一转发通道送进 host.log。
   * 落不落盘由宿主 tracing 过滤决定（debug 默认丢弃），见 `observability/frontend_log.rs`。
   * 只给需要在用户机器上复盘的链路用（如 `[ime-anchor]`），普通 info / debug 不要改用它。
   */
  hostTrace: (level: FrontendTraceLevel, ...args: unknown[]) => {
    const redacted = redactArgs(args);
    forwardToHostLog(level, redacted);
    if (level === FRONTEND_LOG_LEVEL.INFO) console.info(...redacted);
    else console.debug(...redacted);
  },
  /**
   * 立即把待发队列送进 host.log（忽略批量节流，即转发器现有的 `flushNow`）。只给必须及时落盘的
   * 低频自检日志用（如 `[qnav-watchdog]` 心跳 / 熔断）：批量定时器在页面隐藏久了会被浏览器限流。
   */
  flushToHost: () => {
    getHostForwarder()?.flushNow();
  },
};
