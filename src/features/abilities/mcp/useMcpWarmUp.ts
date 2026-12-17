import { useCallback, useRef, useState } from "react";
import type { McpServerSummary } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { mcpApi } from "./mcpApi";
import { shouldWarmUp } from "./mcpToolCountView";

export const MCP_WARM_UP_LOG_TAG = "[mcp] warm up after enable";
const NO_WARMING: ReadonlySet<string> = new Set();

export interface McpWarmUp {
  /** 已发出预热、还没返回的服务器 id（卡片据此显示「正在连接…」）。 */
  warmingIds: ReadonlySet<string>;
  /** 启用成功后调用：后台启动一次并拉工具列表，不阻塞界面。 */
  warmUp: (serverId: string) => void;
}

/**
 * 能力页启用后的后台预热：宿主「启用不启动进程」，没人触发时工具数一直出不来。这里照对话跟进卡
 * 的做法调一次 `listTools(id, true)`；工具数随 `mcp_catalog_changed` 自动刷新。
 * 失败只记日志、不弹错（宿主状态与卡片错误行会如实显示）。
 */
export function useMcpWarmUp(servers: readonly McpServerSummary[]): McpWarmUp {
  // 用 ref 去重：同一轮里连点两次时 state 还没更新。
  const inFlight = useRef(new Set<string>());
  const [warmingIds, setWarmingIds] = useState<ReadonlySet<string>>(NO_WARMING);

  const warmUp = useCallback(
    (serverId: string) => {
      const server = servers.find((item) => item.id === serverId);
      if (!shouldWarmUp(server, inFlight.current.has(serverId))) return;
      inFlight.current.add(serverId);
      setWarmingIds(new Set(inFlight.current));
      void mcpApi
        .listTools(serverId, true)
        .catch((e: unknown) => logger.warn(`${MCP_WARM_UP_LOG_TAG} failed:`, e))
        .finally(() => {
          inFlight.current.delete(serverId);
          setWarmingIds(new Set(inFlight.current));
        });
    },
    [servers],
  );

  return { warmingIds, warmUp };
}
