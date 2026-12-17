/**
 * 「/」菜单四类来源 → 统一条目（纯映射，不读 store、不调宿主）。
 *
 * 可用性口径对齐宿主：
 * - 插件：见 `capabilityPluginSources`（对话插件 / 工作区插件两种接入方式，按记录状态置灰）；
 * - MCP 服务：先看宿主派生的状态（disabled → policy_blocked → config_invalid → untrusted →
 *   运行时），再看已接受的工具数（`mcpAvailability.isMcpServerAvailable` 同一口径）；
 * - MCP 工具：已移除的不列；待审核（new）、被配置禁用、被策略拦截的置灰；
 * - CLI：先看 status（not_found / error），再看 enabled；按需下载（on_demand）可选但带提示。
 * 会话模式不允许本地能力时，本身可用的 MCP / CLI 条目标为 `mode_blocked`（已有更具体原因的保留原因）。
 */
import type { CapabilityKind, CapabilityRef } from "../../../../entities/chat";
import type { CliToolEntry, McpServerSummary, McpToolView } from "../../../../generated/commands";
import type { AvailablePluginWorkspace } from "../../../plugin-workspace/pluginWorkspaceCatalog";
import { isMcpServerAvailable } from "../../../abilities/mcp/mcpAvailability";
import { buildCapabilityRef } from "../ref/capabilityRef";
import {
  CAPABILITY_I18N_NOTICE,
  CAPABILITY_I18N_REASON,
  CAPABILITY_KIND,
  CAPABILITY_NOTICE,
  CAPABILITY_REASON,
  type CapabilityNotice,
  type CapabilityReason,
} from "../ref/constants";

export interface CapabilityItem {
  ref: CapabilityRef;
  description: string;
  /** null 表示可选；否则置灰并显示原因。 */
  reason: CapabilityReason | null;
  /** 可选但需提示的状态（MCP 故障 / 退避中、CLI 按需下载）。 */
  notice: CapabilityNotice | null;
  /** MCP 服务 / 工具所属服务器的宿主 id（`mcpApi.listTools` 用）。 */
  serverId?: string;
  /** 插件：对话插件是本对话已点亮或常驻；工作区插件是本对话已经打开。 */
  active?: boolean;
  /** 插件的接入方式：随对话签发（按需 / 常驻）或随工作区面板签发。 */
  pluginAccess?: "conversation" | "workspace";
  /** 工作区插件（已启用）要打开的那个工作区。 */
  workspace?: AvailablePluginWorkspace;
}

export function isCapabilityItemAvailable(item: CapabilityItem): boolean {
  return item.reason === null;
}

/** 不可用原因 / 提示的 i18n 键（chat 命名空间）。 */
export function capabilityReasonI18nKey(reason: CapabilityReason): string {
  return `${CAPABILITY_I18N_REASON}${reason}`;
}

export function capabilityNoticeI18nKey(notice: CapabilityNotice): string {
  return `${CAPABILITY_I18N_NOTICE}${notice}`;
}

function item(
  kind: CapabilityKind,
  title: string,
  target: string,
  extra: Omit<CapabilityItem, "ref">,
): CapabilityItem[] {
  const ref = buildCapabilityRef({ kind, title, target });
  return ref ? [{ ref, ...extra }] : [];
}

const MCP_STATUS_REASON: Partial<Record<McpServerSummary["status"], CapabilityReason>> = {
  disabled: CAPABILITY_REASON.MCP_DISABLED,
  untrusted: CAPABILITY_REASON.MCP_UNTRUSTED,
  policy_blocked: CAPABILITY_REASON.MCP_POLICY_BLOCKED,
  config_invalid: CAPABILITY_REASON.MCP_CONFIG_INVALID,
};

const MCP_STATUS_NOTICE: Partial<Record<McpServerSummary["status"], CapabilityNotice>> = {
  faulted: CAPABILITY_NOTICE.MCP_FAULTED,
  backoff: CAPABILITY_NOTICE.MCP_BACKOFF,
};

export function mcpServerReason(server: McpServerSummary): CapabilityReason | null {
  const byStatus = MCP_STATUS_REASON[server.status];
  if (byStatus) return byStatus;
  if (!server.enabled) return CAPABILITY_REASON.MCP_DISABLED;
  return isMcpServerAvailable(server) ? null : CAPABILITY_REASON.MCP_NO_TOOLS;
}

export function mcpServerItems(servers: readonly McpServerSummary[]): CapabilityItem[] {
  return servers.flatMap((server) =>
    item(CAPABILITY_KIND.MCP_SERVER, server.name, server.name, {
      description: server.description ?? "",
      reason: mcpServerReason(server),
      notice: MCP_STATUS_NOTICE[server.status] ?? null,
      serverId: server.id,
    }),
  );
}

/** 宿主 `approvalState` 里表示被策略拦截的值。 */
const MCP_APPROVAL_BLOCKED = "blocked";
const MCP_TOOL_STATE_REMOVED: McpToolView["state"] = "removed";
const MCP_TOOL_STATE_NEW: McpToolView["state"] = "new";

export function mcpToolReason(
  tool: McpToolView,
  serverReason: CapabilityReason | null,
): CapabilityReason | null {
  if (serverReason) return serverReason;
  if (tool.state === MCP_TOOL_STATE_NEW) return CAPABILITY_REASON.TOOL_PENDING_REVIEW;
  if (!tool.enabled) return CAPABILITY_REASON.TOOL_DISABLED;
  if (tool.approvalState === MCP_APPROVAL_BLOCKED) return CAPABILITY_REASON.MCP_POLICY_BLOCKED;
  return null;
}

/** 某个服务器的工具条目；target 用模型侧的 `mcp__<server>__<tool>`，没有规范名的不列。 */
export function mcpToolItems(
  server: Pick<CapabilityItem, "reason" | "serverId">,
  tools: readonly McpToolView[],
): CapabilityItem[] {
  return tools.flatMap((tool) => {
    if (tool.state === MCP_TOOL_STATE_REMOVED || !tool.canonicalName) return [];
    return item(CAPABILITY_KIND.MCP_TOOL, tool.title || tool.name, tool.canonicalName, {
      description: tool.description ?? "",
      reason: mcpToolReason(tool, server.reason),
      notice: null,
      serverId: server.serverId,
    });
  });
}

const CLI_STATUS_REASON: Partial<Record<CliToolEntry["status"], CapabilityReason>> = {
  not_found: CAPABILITY_REASON.CLI_NOT_FOUND,
  error: CAPABILITY_REASON.CLI_ERROR,
};
const CLI_STATUS_ON_DEMAND: CliToolEntry["status"] = "on_demand";

export function cliReason(tool: Pick<CliToolEntry, "status" | "enabled">): CapabilityReason | null {
  const byStatus = CLI_STATUS_REASON[tool.status];
  if (byStatus) return byStatus;
  return tool.enabled ? null : CAPABILITY_REASON.CLI_DISABLED;
}

export function cliItems(tools: readonly CliToolEntry[]): CapabilityItem[] {
  return tools.flatMap((tool) =>
    item(CAPABILITY_KIND.CLI, tool.name, tool.name, {
      description: tool.summary ?? "",
      reason: cliReason(tool),
      notice: tool.status === CLI_STATUS_ON_DEMAND ? CAPABILITY_NOTICE.CLI_ON_DEMAND : null,
    }),
  );
}

const LOCAL_KINDS: ReadonlySet<CapabilityKind> = new Set([
  CAPABILITY_KIND.MCP_SERVER,
  CAPABILITY_KIND.MCP_TOOL,
  CAPABILITY_KIND.CLI,
]);

/** 模式不允许本地能力时，本身可用的 MCP / CLI 条目改标 `mode_blocked`。 */
export function applyModeBlock(items: CapabilityItem[], localAllowed: boolean): CapabilityItem[] {
  if (localAllowed) return items;
  return items.map((entry) =>
    LOCAL_KINDS.has(entry.ref.kind) && entry.reason === null
      ? { ...entry, reason: CAPABILITY_REASON.MODE_BLOCKED, notice: null }
      : entry,
  );
}
