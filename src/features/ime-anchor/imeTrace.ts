/**
 * `[ime-anchor]` 前端取证日志：经前端 → 宿主日志通道（`app_frontend_log`）进 host.log，
 * 与宿主 `ime_trace!` 的记录同一前缀、同一文件，按时间就能拼出一次切回的完整链路。
 *
 * 级别由 {@link IME_ANCHOR_TRACE_AT_INFO} 决定；只记原因、状态与耗时，不记输入内容。
 */
import { FRONTEND_LOG_LEVEL, type FrontendTraceLevel } from "../../platform/frontendLogConstants";
import { logger } from "../../platform/log";
import { IME_ANCHOR_LOG_PREFIX, IME_ANCHOR_TRACE_AT_INFO } from "./constants";

export type ImeTraceFields = Record<string, string | number | boolean | null>;

export function imeTraceLevel(atInfo: boolean = IME_ANCHOR_TRACE_AT_INFO): FrontendTraceLevel {
  return atInfo ? FRONTEND_LOG_LEVEL.INFO : FRONTEND_LOG_LEVEL.DEBUG;
}

function formatValue(value: string | number | boolean | null): string {
  if (typeof value === "number") return String(Math.round(value));
  return String(value);
}

/** `[ime-anchor] <事件> k=v k=v`：毫秒取整，便于在 host.log 里按字段检索。 */
export function formatImeTrace(event: string, fields: ImeTraceFields = {}): string {
  const parts = Object.entries(fields).map(([key, value]) => `${key}=${formatValue(value)}`);
  return [IME_ANCHOR_LOG_PREFIX, event, ...parts].join(" ");
}

export function imeTrace(event: string, fields: ImeTraceFields = {}): void {
  logger.hostTrace(imeTraceLevel(), formatImeTrace(event, fields));
}
