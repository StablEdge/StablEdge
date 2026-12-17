/**
 * 「/」菜单的数据 hook：插件 / MCP 服务 / MCP 工具 / CLI 四类合并成一个列表，带可用性原因。
 *
 * - 菜单打开时读一次三类来源（插件记录顺带刷新插件点亮目录），打开期间跟随宿主事件刷新；
 * - 插件条目的 `active`：对话插件看点亮 / 常驻，工作区插件看本对话是否已打开（会话在、
 *   锚点指向本对话，与对话插件选择器同一口径），外置窗口插件看主窗口是否开着；
 * - MCP 工具按服务器懒加载并缓存：菜单展开某个服务器时调 `loadTools`，过滤词够长时自动加载
 *   全部可用服务器的工具参与匹配；目录变更事件只作废那一个服务器的缓存；
 * - 每类请求带序号，晚到的旧结果直接丢弃。
 *
 * 只出数据，不渲染；视觉阶段的菜单组件消费 {@link CapabilityCatalog}。
 * 读宿主（来源与工具的请求、事件刷新）见 `useCapabilitySourceLoader`；这里只合并与过滤。
 */
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { UiChatMode } from "../../../../entities/chat";
import {
  activationMode,
  activationThreadKey,
  usePluginActivationStore,
} from "../../../plugin-workspace/pluginActivationStore";
import { usePluginWorkspaceStore } from "../../../plugin-workspace/pluginWorkspaceStore";
import { useOpenPluginWindows } from "../../../plugin-window/useOpenPluginWindows";
import { openedWorkspacePluginIds, pluginItems } from "./capabilityPluginSources";
import {
  applyModeBlock,
  cliItems,
  mcpServerItems,
  mcpToolItems,
  type CapabilityItem,
} from "./capabilitySources";
import { filterCapabilityItems, parseCapabilityQuery } from "./capabilityCatalogFilter";
import { useCapabilitySourceLoader } from "./useCapabilitySourceLoader";
import {
  CAPABILITY_KIND,
  CAPABILITY_LOCAL_TOOL_MODES,
  CAPABILITY_TOOL_QUERY_MIN_CHARS,
  PLUGIN_MODE_RESIDENT,
} from "../ref/constants";

export interface UseCapabilityCatalogParams {
  /** 输入框所属对话；`null` = 新对话草稿。决定插件条目的 `active`。 */
  threadId: string | null | undefined;
  chatMode: UiChatMode;
  /** 团队对话：本地 MCP / CLI 不可用。 */
  team?: boolean;
  /** 菜单是否打开；关着时不读宿主、不订阅事件。 */
  open: boolean;
  /** 「/」之后的过滤词（可带 `plugin:` / `mcp:` / `tool:` / `cli:` 前缀）。 */
  query: string;
}

export interface CapabilityCatalog {
  /** 过滤、排序后的条目（可用在前）；过滤词够长时含已加载的 MCP 工具。 */
  items: CapabilityItem[];
  /** 三类来源的全部条目（不含工具、未过滤，已叠加模式拦截）；「/」菜单自己分组打分。 */
  allItems: CapabilityItem[];
  /** 已加载的工具（按服务器 id），未过滤；菜单展开服务器时用。 */
  toolsByServer: Readonly<Record<string, CapabilityItem[]>>;
  /** 正在加载工具的服务器 id。 */
  loadingTools: ReadonlySet<string>;
  /** 当前档位是否允许本地 MCP / CLI；为 false 时这两类条目标 `mode_blocked`。 */
  localToolsAllowed: boolean;
  /** 三类来源的首轮读取是否在进行。 */
  loading: boolean;
  loadTools: (serverId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useCapabilityCatalog({
  threadId,
  chatMode,
  team = false,
  open,
  query,
}: UseCapabilityCatalogParams): CapabilityCatalog {
  const { i18n } = useTranslation();
  const { sources, loading, rawTools, loadingTools, loadTools, refresh } =
    useCapabilitySourceLoader(open);

  const threadKey = activationThreadKey(threadId);
  const activated = usePluginActivationStore((s) => s.activatedByThread[threadKey]);
  const modes = usePluginActivationStore((s) => s.modes);
  const surfaceAnchors = usePluginActivationStore((s) => s.surfaceAnchors);
  const sessions = usePluginWorkspaceStore((s) => s.sessions);
  const openWindows = useOpenPluginWindows(open);
  const localToolsAllowed = CAPABILITY_LOCAL_TOOL_MODES.has(chatMode) && !team;

  const activeIds = useMemo(() => {
    const ids = new Set(activated ?? []);
    for (const pluginId of Object.keys(modes)) {
      if (activationMode({ modes }, pluginId) === PLUGIN_MODE_RESIDENT) ids.add(pluginId);
    }
    return ids;
  }, [activated, modes]);
  const openedIds = useMemo(
    () => openedWorkspacePluginIds(sessions, surfaceAnchors, threadKey),
    [sessions, surfaceAnchors, threadKey],
  );

  const serverItems = useMemo(() => mcpServerItems(sources.servers), [sources.servers]);

  const toolsByServer = useMemo(() => {
    const out: Record<string, CapabilityItem[]> = {};
    for (const server of serverItems) {
      const tools = server.serverId ? rawTools[server.serverId] : undefined;
      if (server.serverId && tools) {
        out[server.serverId] = applyModeBlock(mcpToolItems(server, tools), localToolsAllowed);
      }
    }
    return out;
  }, [serverItems, rawTools, localToolsAllowed]);

  const parsedQuery = useMemo(() => parseCapabilityQuery(query), [query]);
  const searchTools =
    parsedQuery.text.length >= CAPABILITY_TOOL_QUERY_MIN_CHARS &&
    (parsedQuery.kind === null || parsedQuery.kind === CAPABILITY_KIND.MCP_TOOL);

  // 依赖 rawTools：目录变更作废某个服务器的缓存后，过滤词仍在时要重新加载它。
  useEffect(() => {
    if (!open || !searchTools) return;
    for (const server of serverItems) {
      if (server.reason === null && server.serverId) void loadTools(server.serverId);
    }
  }, [open, searchTools, serverItems, rawTools, loadTools]);

  const allItems = useMemo(
    () => [
      ...pluginItems(sources.plugins, {
        locale: i18n.language,
        activeIds,
        openedIds,
        openWindows,
      }),
      ...applyModeBlock(serverItems, localToolsAllowed),
      ...applyModeBlock(cliItems(sources.cli), localToolsAllowed),
    ],
    [sources, i18n.language, activeIds, openedIds, openWindows, serverItems, localToolsAllowed],
  );

  const items = useMemo(() => {
    const tools = searchTools ? Object.values(toolsByServer).flat() : [];
    return filterCapabilityItems([...allItems, ...tools], parsedQuery);
  }, [allItems, searchTools, toolsByServer, parsedQuery]);

  return {
    items,
    allItems,
    toolsByServer,
    loadingTools,
    localToolsAllowed,
    loading,
    loadTools,
    refresh,
  };
}
