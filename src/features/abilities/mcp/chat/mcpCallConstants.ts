/**
 * MCP 工具调用 SSE 帧（`mcp_tool_started` / `mcp_tool_progress` / `mcp_tool_finished`）的字段名与取值。
 * 与 sidecar `python/app/mcp/constants.py`、`app/agent/services/mcp_adapter.py::call_mcp` 一致，
 * 登记见 `docs/events.md`「本地 MCP 工具调用」。
 */
export const MCP_CALL_FIELD = {
  CALL_ID: "tool_call_id",
  NAME: "name",
  SERVER: "server",
  TOOL: "tool",
  REQUEST_ID: "request_id",
  STATUS: "status",
  DURATION_MS: "duration_ms",
  CODE: "code",
  TRUNCATED: "truncated",
  /** 对话安全档为「不进行安全确认」，宿主没弹卡直接放行（sidecar `SAFETY_AUTO_ALLOWED_KEY`）。 */
  SAFETY_AUTO_ALLOWED: "safety_auto_allowed",
  /** 由服务器级「始终允许」放行（sidecar `SERVER_RULE_ALLOWED_KEY`）。 */
  SERVER_RULE_ALLOWED: "server_rule_allowed",
  PROGRESS: "progress",
  TOTAL: "total",
  MESSAGE: "message",
} as const;

/** finished 帧的 status 取值（sidecar `FINISH_STATUS_*`）。 */
export const MCP_FINISH_STATUS = {
  OK: "ok",
  ERROR: "error",
  DENIED: "denied",
  CANCELLED: "cancelled",
} as const;
export type McpFinishStatus = (typeof MCP_FINISH_STATUS)[keyof typeof MCP_FINISH_STATUS];

/** 进行中 / 已结束（没收到 finished 时按进行中）。 */
export const MCP_CALL_PHASE = { RUNNING: "running", FINISHED: "finished" } as const;
export type McpCallPhase = (typeof MCP_CALL_PHASE)[keyof typeof MCP_CALL_PHASE];

/** 进度说明是服务器自报文本，卡片上只显示这么多字符。 */
export const MCP_PROGRESS_MESSAGE_MAX_CHARS = 120;
/** 调用状态只在内存里保留最近这么多条，长会话不无限增长。 */
export const MCP_CALL_STATE_MAX_ENTRIES = 200;
export const MS_PER_SECOND = 1000;
/** 耗时显示保留的小数位。 */
export const DURATION_FRACTION_DIGITS = 1;
