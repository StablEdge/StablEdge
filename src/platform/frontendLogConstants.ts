/**
 * 前端 warn / error 转发到宿主 host.log 的节流与截断参数。
 *
 * `FRONTEND_LOG_MAX_MESSAGE_CHARS` / `FRONTEND_LOG_MAX_BATCH_ENTRIES` 与宿主
 * `src-tauri/src/observability/frontend_log.rs` 同名常量保持一致：宿主按同样上限再截一次，
 * 前端先截是为了不把超长内容送过 IPC。
 */

/** 无新触发时，积攒多久发一批。 */
export const FRONTEND_LOG_FLUSH_INTERVAL_MS = 2_000;
/** 两次发送之间的最小间隔：攒满一批也不会比这更频繁地调用宿主。 */
export const FRONTEND_LOG_MIN_SEND_INTERVAL_MS = 1_000;
/** 单批最多条数（合并后的不同消息数）；攒满即尝试立即发送。 */
export const FRONTEND_LOG_MAX_BATCH_ENTRIES = 50;
/** 待发队列上限；宿主迟迟收不走时多出的新消息只计数，不再排队。 */
export const FRONTEND_LOG_MAX_PENDING_ENTRIES = 200;
/** 单条消息最大字符数（截断后再追加省略号）。 */
export const FRONTEND_LOG_MAX_MESSAGE_CHARS = 2_000;
export const FRONTEND_LOG_TRUNCATION_SUFFIX = "...";

/**
 * 转发级别；值与宿主 `FrontendLogLevel` 的 snake_case 序列化一致。
 *
 * `logger.warn` / `logger.error` 走 WARN / ERROR；INFO / DEBUG 只给 `logger.hostTrace`（链路取证，
 * 如 `[ime-anchor]`）用，`logger.info` / `logger.debug` 仍不转发。宿主把 INFO / DEBUG 写在独立
 * target `renderer_trace` 上，DEBUG 默认被过滤，`RUST_LOG=renderer_trace=debug` 可放开。
 */
export const FRONTEND_LOG_LEVEL = {
  WARN: "warn",
  ERROR: "error",
  INFO: "info",
  DEBUG: "debug",
} as const;
export type FrontendLogLevel = (typeof FRONTEND_LOG_LEVEL)[keyof typeof FRONTEND_LOG_LEVEL];
/** `logger.hostTrace` 可用的级别。 */
export type FrontendTraceLevel = typeof FRONTEND_LOG_LEVEL.INFO | typeof FRONTEND_LOG_LEVEL.DEBUG;

/** 队列溢出时附在下一批末尾的汇总行前缀。 */
export const FRONTEND_LOG_DROPPED_PREFIX = "[logger] pending queue full, dropped";

/** 页面卸载 / 窗口关闭前尽量冲刷一次。 */
export const FRONTEND_LOG_UNLOAD_EVENTS = ["pagehide", "beforeunload"] as const;
