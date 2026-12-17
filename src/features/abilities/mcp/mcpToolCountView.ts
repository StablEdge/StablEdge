import type { McpServerStatus, McpServerSummary } from "../../../generated/commands";
import { STATUS_NEEDS_AUTH } from "./constants";

/**
 * 能力页卡片底部「工具数」那一格显示什么：
 * - `connecting`：宿主正在启动（`starting`），或本页刚启用、后台预热还没返回；显示「正在连接…并获取工具…」。
 * - `notFetched`：空闲且从没同步成功过，没人在拉；显示「尚未获取工具」，不说成「0 个工具」。
 * - `count`：其余情况照常显示工具数（包括同步过、确实一个工具都没有的服务器）。
 */
export const TOOL_COUNT_VIEW = {
  CONNECTING: "connecting",
  NOT_FETCHED: "notFetched",
  COUNT: "count",
} as const;
export type McpToolCountView = (typeof TOOL_COUNT_VIEW)[keyof typeof TOOL_COUNT_VIEW];

export const STATUS_STARTING: McpServerStatus = "starting";
export const STATUS_IDLE: McpServerStatus = "idle";

/**
 * 有没有工具快照。宿主只在 `sync_tools` 拉完目录、写快照时一并写 `protocol_hint`
 * （`store::set_connection_info`），所以它为 null 且工具数为 0 就是从没同步成功过。
 */
export function hasToolSnapshot(server: McpServerSummary): boolean {
  return server.protocolHint !== null || server.toolCount > 0;
}

/** `warming`：本页启用后发出的后台预热还没返回（见 `useMcpWarmUp`）。 */
export function mcpToolCountView(server: McpServerSummary, warming: boolean): McpToolCountView {
  if (server.status === STATUS_STARTING || warming) return TOOL_COUNT_VIEW.CONNECTING;
  // 需要登录的远程服务器没同步过目录时和空闲一样显示「尚未获取工具」。
  const waiting = server.status === STATUS_IDLE || server.status === STATUS_NEEDS_AUTH;
  if (waiting && !hasToolSnapshot(server)) return TOOL_COUNT_VIEW.NOT_FETCHED;
  return TOOL_COUNT_VIEW.COUNT;
}

/** 启用成功后要不要后台预热：已在预热、正在启动或已有快照都跳过，避免重复拉起进程。 */
export function shouldWarmUp(server: McpServerSummary | undefined, inFlight: boolean): boolean {
  if (inFlight) return false;
  if (!server) return true;
  return server.status !== STATUS_STARTING && !hasToolSnapshot(server);
}
