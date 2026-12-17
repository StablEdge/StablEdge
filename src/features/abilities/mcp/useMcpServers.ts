import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { McpServerSummary } from "../../../generated/commands";
import { EVENT } from "../../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../../platform/listen";
import { logger } from "../../../platform/log";
import { MCP_LIST_LOG_TAG, MCP_LIST_RELOAD_DEBOUNCE_MS } from "./constantsList";
import { mcpApi, mcpErrorText } from "./mcpApi";
import { createCoalescedReload } from "./mcpReloadScheduler";

export interface McpServersState {
  servers: McpServerSummary[];
  loaded: boolean;
  error: string | null;
  reload: () => Promise<void>;
  /** 某个服务器的工具目录有差异时递增；详情页的工具标签据此重读。 */
  catalogTick: number;
  catalogServerId: string | null;
}

/**
 * 服务器列表：挂载时读一次，之后跟随宿主事件刷新。
 *
 * 状态事件先就地改那一行（列表不闪），再重读拿工具计数；目录与策略事件直接重读。事件触发的重读
 * 去抖合并、同一时刻只有一个请求在飞（见 `createCoalescedReload`）；`reload()` 立即发。
 */
export function useMcpServers(): McpServersState {
  const [servers, setServers] = useState<McpServerSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalogTick, setCatalogTick] = useState(0);
  const [catalogServerId, setCatalogServerId] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    // 卸载后到点的补发不再打宿主。
    if (!alive.current) return;
    const started = performance.now();
    logger.debug(`${MCP_LIST_LOG_TAG} start`);
    try {
      const list = await mcpApi.listServers();
      logger.debug(`${MCP_LIST_LOG_TAG} done`, {
        ms: Math.round(performance.now() - started),
        servers: list.length,
      });
      if (!alive.current) return;
      setServers(list);
      setError(null);
    } catch (e) {
      logger.error("[mcp] list servers failed:", e);
      logger.debug(`${MCP_LIST_LOG_TAG} failed`, { ms: Math.round(performance.now() - started) });
      if (alive.current) setError(mcpErrorText(e));
    } finally {
      if (alive.current) setLoaded(true);
    }
  }, []);

  const scheduler = useMemo(() => createCoalescedReload(load, MCP_LIST_RELOAD_DEBOUNCE_MS), [load]);

  useEffect(() => {
    alive.current = true;
    void scheduler.run();
    const unlisteners: Promise<UnlistenFn>[] = [
      listenHostEvent(EVENT.HOST.MCP_SERVER_STATUS, (event) => {
        const { serverId, status, lastError } = event.payload;
        setServers((prev) =>
          prev.map((item) => (item.id === serverId ? { ...item, status, lastError } : item)),
        );
        scheduler.schedule();
      }),
      listenHostEvent(EVENT.HOST.MCP_CATALOG_CHANGED, (event) => {
        setCatalogServerId(event.payload.serverId);
        setCatalogTick((tick) => tick + 1);
        scheduler.schedule();
      }),
      listenHostEvent(EVENT.HOST.MCP_POLICY_CHANGED, () => {
        scheduler.schedule();
      }),
    ];
    return () => {
      alive.current = false;
      scheduler.cancel();
      for (const pending of unlisteners) void pending.then((unlisten) => unlisten());
    };
  }, [scheduler]);

  return { servers, loaded, error, reload: scheduler.run, catalogTick, catalogServerId };
}
