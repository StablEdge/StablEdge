/**
 * 「/」菜单三类来源（插件记录 / MCP 服务 / CLI）与 MCP 工具的读取：
 *
 * - 菜单打开时读一次三类来源（插件记录顺带刷新插件点亮目录），打开期间跟随宿主事件刷新；
 * - MCP 工具按服务器懒加载并缓存（`loadTools`）；目录变更事件只作废那一个服务器的缓存；
 * - 每类请求带序号，晚到的旧结果直接丢弃；读到的数据顺手发布进能力快照。
 *
 * 只管读，不合并、不过滤；合并与过滤在 `useCapabilityCatalog`。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CliToolEntry,
  McpServerSummary,
  McpToolView,
  PluginRecord,
} from "../../../../generated/commands";
import { EVENT } from "../../../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../../../platform/listen";
import { logger } from "../../../../platform/log";
import { listPluginRecords } from "../../../../platform/pluginWorkspace";
import { mcpApi } from "../../../abilities/mcp/mcpApi";
import { cliApi } from "../../../abilities/cli/cliApi";
import { useCliCatalogListener } from "../../../abilities/cli/useCliCatalogListener";
import {
  mapActivatablePlugins,
  usePluginActivationStore,
} from "../../../plugin-workspace/pluginActivationStore";
import {
  dropCapabilityTools,
  publishCapabilityCli,
  publishCapabilityServers,
  publishCapabilitySources,
  publishCapabilityTools,
} from "./capabilitySnapshotStore";

export interface CapabilitySourceData {
  plugins: PluginRecord[];
  servers: McpServerSummary[];
  cli: CliToolEntry[];
}

export interface CapabilitySourceLoader {
  sources: CapabilitySourceData;
  /** 三类来源的首轮读取是否在进行。 */
  loading: boolean;
  /** 已加载的宿主原始工具（按服务器 id）。 */
  rawTools: Record<string, McpToolView[]>;
  /** 正在加载工具的服务器 id。 */
  loadingTools: ReadonlySet<string>;
  loadTools: (serverId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

const EMPTY_SOURCES: CapabilitySourceData = { plugins: [], servers: [], cli: [] };

function settled<T>(result: PromiseSettledResult<T>, label: string, fallback: T): T {
  if (result.status === "fulfilled") return result.value;
  logger.warn(`[capability-menu] ${label} failed`, { error: String(result.reason) });
  return fallback;
}

/** `open` = 菜单是否打开；关着时不读宿主、不订阅事件。 */
export function useCapabilitySourceLoader(open: boolean): CapabilitySourceLoader {
  const [sources, setSources] = useState<CapabilitySourceData>(EMPTY_SOURCES);
  const [loading, setLoading] = useState(false);
  const [rawTools, setRawTools] = useState<Record<string, McpToolView[]>>({});
  const [loadingTools, setLoadingTools] = useState<ReadonlySet<string>>(new Set());
  const openRef = useRef(open);
  openRef.current = open;
  const sourceSeq = useRef(0);
  const serverSeq = useRef(0);
  const cliSeq = useRef(0);
  const toolSeq = useRef<Record<string, number>>({});
  const inflight = useRef(new Set<string>());
  const rawToolsRef = useRef(rawTools);
  rawToolsRef.current = rawTools;

  const refresh = useCallback(async () => {
    const seq = ++sourceSeq.current;
    setLoading(true);
    const [plugins, servers, cli] = await Promise.allSettled([
      listPluginRecords(),
      mcpApi.listServers(),
      cliApi.list(),
    ]);
    if (seq !== sourceSeq.current) return;
    const next: CapabilitySourceData = {
      plugins: settled(plugins, "list plugins", [] as PluginRecord[]),
      servers: settled(servers, "list mcp servers", [] as McpServerSummary[]),
      cli: settled(cli, "list cli tools", [] as CliToolEntry[]),
    };
    if (plugins.status === "fulfilled") {
      usePluginActivationStore.getState().setCatalog(mapActivatablePlugins(next.plugins));
    }
    setSources(next);
    publishCapabilitySources(next);
    setLoading(false);
  }, []);

  const reloadServers = useCallback(async () => {
    const seq = ++serverSeq.current;
    try {
      const servers = await mcpApi.listServers();
      if (seq !== serverSeq.current) return;
      setSources((prev) => ({ ...prev, servers }));
      publishCapabilityServers(servers);
    } catch (error) {
      logger.warn("[capability-menu] reload mcp servers failed", { error: String(error) });
    }
  }, []);

  const reloadCli = useCallback(() => {
    if (!openRef.current) return;
    const seq = ++cliSeq.current;
    cliApi.list().then(
      (cli) => {
        if (seq !== cliSeq.current) return;
        setSources((prev) => ({ ...prev, cli }));
        publishCapabilityCli(cli);
      },
      (error: unknown) =>
        logger.warn("[capability-menu] reload cli failed", { error: String(error) }),
    );
  }, []);

  const dropTools = useCallback((serverId: string | null) => {
    const ids = serverId === null ? Object.keys(toolSeq.current) : [serverId];
    for (const id of ids) {
      toolSeq.current[id] = (toolSeq.current[id] ?? 0) + 1;
      inflight.current.delete(id);
    }
    setLoadingTools((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
    dropCapabilityTools(serverId);
    setRawTools((prev) => {
      if (serverId === null) return {};
      const { [serverId]: _dropped, ...rest } = prev;
      return rest;
    });
  }, []);

  const loadTools = useCallback(async (serverId: string) => {
    if (rawToolsRef.current[serverId] || inflight.current.has(serverId)) return;
    const seq = (toolSeq.current[serverId] ?? 0) + 1;
    toolSeq.current[serverId] = seq;
    inflight.current.add(serverId);
    setLoadingTools((prev) => new Set(prev).add(serverId));
    try {
      const tools = await mcpApi.listTools(serverId, false);
      if (toolSeq.current[serverId] === seq) {
        setRawTools((prev) => ({ ...prev, [serverId]: tools }));
        publishCapabilityTools(serverId, tools);
      }
    } catch (error) {
      logger.warn("[capability-menu] list mcp tools failed", { serverId, error: String(error) });
    } finally {
      inflight.current.delete(serverId);
      if (toolSeq.current[serverId] === seq) {
        setLoadingTools((prev) => {
          const next = new Set(prev);
          next.delete(serverId);
          return next;
        });
      }
    }
  }, []);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  useEffect(() => {
    if (!open) return;
    const unlisteners: Promise<UnlistenFn>[] = [
      listenHostEvent(EVENT.HOST.MCP_SERVER_STATUS, () => void reloadServers()),
      listenHostEvent(EVENT.HOST.MCP_CATALOG_CHANGED, (event) => {
        dropTools(event.payload.serverId);
        void reloadServers();
      }),
      listenHostEvent(EVENT.HOST.MCP_POLICY_CHANGED, () => {
        dropTools(null);
        void reloadServers();
      }),
    ];
    return () => {
      for (const pending of unlisteners) void pending.then((unlisten) => unlisten());
    };
  }, [open, reloadServers, dropTools]);

  useCliCatalogListener(reloadCli);

  return { sources, loading, rawTools, loadingTools, loadTools, refresh };
}
