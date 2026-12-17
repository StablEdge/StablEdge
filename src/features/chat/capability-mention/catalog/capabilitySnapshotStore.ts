/**
 * 能力来源的共享快照：包裹（输入框 / 已发气泡）与悬停卡按「当前」状态画，读这一份。
 *
 * - 「/」菜单读到新数据时顺手发布进来（`publishCapabilitySources` / `publishCapabilityTools`），
 *   包裹不用自己再请求；
 * - 包裹首次出现或悬停卡打开时调 {@link ensureCapabilitySnapshot}：没读过或超过
 *   {@link CAPABILITY_SNAPSHOT_TTL_MS} 才重读，同一时刻只有一个请求在路上；
 * - MCP 工具按服务器懒加载（只有工具包裹 / 卡片要用时才拉）。
 *
 * 只存宿主原始记录；映射成条目在 {@link useCapabilityLookup} 里按语言 memo。
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import type {
  CliToolEntry,
  McpServerSummary,
  McpToolView,
  PluginRecord,
} from "../../../../generated/commands";
import { logger } from "../../../../platform/log";
import { fetchPluginIconDataUrl, listPluginRecords } from "../../../../platform/pluginWorkspace";
import { cliApi } from "../../../abilities/cli/cliApi";
import { mcpApi } from "../../../abilities/mcp/mcpApi";
import { EMPTY_PLUGIN_CONTEXT, pluginItems } from "./capabilityPluginSources";
import { capabilityKey } from "../ref/capabilityRef";
import { cliItems, mcpServerItems, mcpToolItems, type CapabilityItem } from "./capabilitySources";

/** 快照的有效期：过了这么久，下一次悬停 / 新包裹出现时重读。 */
export const CAPABILITY_SNAPSHOT_TTL_MS = 30_000;

export interface CapabilitySources {
  plugins: PluginRecord[];
  servers: McpServerSummary[];
  cli: CliToolEntry[];
}

interface CapabilitySnapshotState extends CapabilitySources {
  /** 最近一次三类来源读取完成的时刻；null = 还没读过。 */
  loadedAt: number | null;
  /** 已加载的工具（按服务器 id）。 */
  tools: Readonly<Record<string, McpToolView[]>>;
}

const EMPTY_STATE: CapabilitySnapshotState = {
  plugins: [],
  servers: [],
  cli: [],
  loadedAt: null,
  tools: {},
};

export const useCapabilitySnapshotStore = create<CapabilitySnapshotState>(() => EMPTY_STATE);

let inflight: Promise<void> | null = null;
const toolInflight = new Map<string, Promise<void>>();

export function publishCapabilitySources(sources: CapabilitySources): void {
  useCapabilitySnapshotStore.setState({ ...sources, loadedAt: Date.now() });
}

export function publishCapabilityServers(servers: McpServerSummary[]): void {
  useCapabilitySnapshotStore.setState({ servers });
}

export function publishCapabilityCli(cli: CliToolEntry[]): void {
  useCapabilitySnapshotStore.setState({ cli });
}

export function publishCapabilityTools(serverId: string, tools: McpToolView[]): void {
  useCapabilitySnapshotStore.setState((state) => ({
    tools: { ...state.tools, [serverId]: tools },
  }));
}

/** 作废某个服务器（null = 全部）的工具缓存。 */
export function dropCapabilityTools(serverId: string | null): void {
  useCapabilitySnapshotStore.setState((state) => {
    if (serverId === null) return { tools: {} };
    const { [serverId]: _dropped, ...rest } = state.tools;
    return { tools: rest };
  });
}

/** 取一类来源的列表：请求失败或宿主回了不是数组的东西时按空列表算。 */
function settledList<T>(result: PromiseSettledResult<T[]>, label: string): T[] {
  if (result.status === "fulfilled" && Array.isArray(result.value)) return result.value;
  const error = result.status === "rejected" ? String(result.reason) : "not a list";
  logger.warn(`[capability-snapshot] ${label} failed`, { error });
  return [];
}

/** 没读过或已过期时重读三类来源；并发调用共用同一个请求。 */
export function ensureCapabilitySnapshot(now: number = Date.now()): Promise<void> {
  const { loadedAt } = useCapabilitySnapshotStore.getState();
  if (loadedAt !== null && now - loadedAt < CAPABILITY_SNAPSHOT_TTL_MS) return Promise.resolve();
  if (inflight) return inflight;
  inflight = Promise.allSettled([listPluginRecords(), mcpApi.listServers(), cliApi.list()])
    .then(([plugins, servers, cli]) => {
      publishCapabilitySources({
        plugins: settledList<PluginRecord>(plugins, "list plugins"),
        servers: settledList<McpServerSummary>(servers, "list mcp servers"),
        cli: settledList<CliToolEntry>(cli, "list cli tools"),
      });
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** 某个服务器的工具没加载过时拉一次。 */
export function ensureCapabilityTools(serverId: string): Promise<void> {
  if (useCapabilitySnapshotStore.getState().tools[serverId]) return Promise.resolve();
  const pending = toolInflight.get(serverId);
  if (pending) return pending;
  const request = mcpApi
    .listTools(serverId, false)
    .then(
      (tools) => publishCapabilityTools(serverId, Array.isArray(tools) ? tools : []),
      (error: unknown) =>
        logger.warn("[capability-snapshot] list mcp tools failed", {
          serverId,
          error: String(error),
        }),
    )
    .finally(() => toolInflight.delete(serverId));
  toolInflight.set(serverId, request);
  return request;
}

/** 快照读过且插件记录里已经没有这个插件（被卸载）。 */
export function isPluginRemoved(pluginId: string): boolean {
  const { loadedAt, plugins } = useCapabilitySnapshotStore.getState();
  return loadedAt !== null && !plugins.some((record) => record.plugin_id === pluginId);
}

/** 测试用：清空快照与在途请求。 */
export function resetCapabilitySnapshot(): void {
  inflight = null;
  toolInflight.clear();
  useCapabilitySnapshotStore.setState(EMPTY_STATE, true);
}

export interface CapabilityLookup {
  /** 三类来源是否至少读过一次；没读过时包裹一律按可用画（不误报「已移除」）。 */
  ready: boolean;
  /** `kind:target` → 条目（未叠加模式拦截）。 */
  items: ReadonlyMap<string, CapabilityItem>;
  /** 已加载工具的服务器 id → 工具条目。 */
  toolsByServer: Readonly<Record<string, CapabilityItem[]>>;
  sources: CapabilitySources;
}

export function buildCapabilityLookup(
  state: CapabilitySnapshotState,
  locale: string,
): CapabilityLookup {
  const servers = mcpServerItems(state.servers);
  const toolsByServer: Record<string, CapabilityItem[]> = {};
  for (const server of servers) {
    const tools = server.serverId ? state.tools[server.serverId] : undefined;
    if (server.serverId && tools) toolsByServer[server.serverId] = mcpToolItems(server, tools);
  }
  const all = [
    ...pluginItems(state.plugins, { locale, ...EMPTY_PLUGIN_CONTEXT }),
    ...servers,
    ...Object.values(toolsByServer).flat(),
    ...cliItems(state.cli),
  ];
  return {
    ready: state.loadedAt !== null,
    items: new Map(all.map((entry) => [capabilityKey(entry.ref), entry])),
    toolsByServer,
    sources: { plugins: state.plugins, servers: state.servers, cli: state.cli },
  };
}

/** 订阅快照并按当前语言映射成条目。 */
export function useCapabilityLookup(): CapabilityLookup {
  const { i18n } = useTranslation();
  const plugins = useCapabilitySnapshotStore((s) => s.plugins);
  const servers = useCapabilitySnapshotStore((s) => s.servers);
  const cli = useCapabilitySnapshotStore((s) => s.cli);
  const tools = useCapabilitySnapshotStore((s) => s.tools);
  const loadedAt = useCapabilitySnapshotStore((s) => s.loadedAt);
  return useMemo(
    () => buildCapabilityLookup({ plugins, servers, cli, tools, loadedAt }, i18n.language),
    [plugins, servers, cli, tools, loadedAt, i18n.language],
  );
}

/** 插件图标 data URL 缓存：同一个插件在多处包裹里只读一次。 */
const iconCache = new Map<string, Promise<string | null>>();

export function loadPluginIconUrl(pluginId: string): Promise<string | null> {
  const cached = iconCache.get(pluginId);
  if (cached) return cached;
  const request = fetchPluginIconDataUrl(pluginId).catch((error: unknown) => {
    logger.warn("[capability-snapshot] plugin icon load failed", {
      pluginId,
      error: String(error),
    });
    iconCache.delete(pluginId);
    return null;
  });
  iconCache.set(pluginId, request);
  return request;
}

/** 测试用：清空图标缓存。 */
export function resetPluginIconCache(): void {
  iconCache.clear();
}

/** 插件是否声明了可解析的图标（同 `entities/knowledge-plugin/adapter` 的口径）。 */
export function pluginRecordHasIcon(record: PluginRecord): boolean {
  const resourceId = record.manifest.icon?.resource_id;
  if (!resourceId) return false;
  return (record.manifest.contributions?.resources ?? []).some((item) => item.id === resourceId);
}
