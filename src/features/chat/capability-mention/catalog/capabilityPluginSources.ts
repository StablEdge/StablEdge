/**
 * 「/」菜单的插件条目（纯映射，不读 store、不调宿主）。口径照 UIUX 稿 4.1 与 ⑥：
 *
 * - 对话插件：与 Host 签发 Activation 同一口径（已启用、有 Worker 与 Skill、没有工作区，即
 *   `mapActivatablePlugins`），`active` = 本对话已点亮或常驻；
 * - 工作区插件：已启用且拿到 `ui.workspace` 授权的（`mapAvailablePluginWorkspaces`，一个插件
 *   多个工作区时取第一个），`active` = 本对话已经打开；没打开的选中时先打开再插入；
 *   该工作区有主窗口（外置窗口插件）时 `active` = 主窗口开着（窗口是进程级的，不分对话）；
 * - 没启用的（停用 / 正在启用 / 启用失败）按插件记录置灰；有工作区或有 Worker + Skill 的才列；
 * - 每个 `plugin_id` 只出一条。
 */
import {
  pluginDescription,
  pluginDisplayName,
} from "../../../../entities/knowledge-plugin/display";
import type { PluginRecord } from "../../../../generated/commands";
import type { PluginWindowInfo } from "../../../../platform/pluginWindows";
import { findOpenWindow } from "../../../plugin-window/useOpenPluginWindows";
import { mapActivatablePlugins } from "../../../plugin-workspace/pluginActivationStore";
import {
  mapAvailablePluginWorkspaces,
  type AvailablePluginWorkspace,
} from "../../../plugin-workspace/pluginWorkspaceCatalog";
import type { PluginWorkspaceEntry } from "../../../plugin-workspace/pluginWorkspaceEntries";
import { buildCapabilityRef } from "../ref/capabilityRef";
import type { CapabilityItem } from "./capabilitySources";
import {
  CAPABILITY_KIND,
  CAPABILITY_REASON,
  PLUGIN_STATUS_ENABLED,
  PLUGIN_STATUS_ENABLING,
  PLUGIN_STATUS_FAILED,
  type CapabilityReason,
} from "../ref/constants";

/** 插件的接入方式：随对话签发（按需 / 常驻），或随工作区面板签发。 */
export type PluginAccess = "conversation" | "workspace";

export interface PluginItemsContext {
  locale: string;
  /** 本对话已点亮或常驻的对话插件。 */
  activeIds: ReadonlySet<string>;
  /** 本对话里已经打开工作区的插件。 */
  openedIds: ReadonlySet<string>;
  /** 当前打开中的插件窗口；外置窗口插件按它判断主窗口是否开着。缺省视为都没开。 */
  openWindows?: readonly PluginWindowInfo[];
}

interface PluginManifestShape {
  workers?: unknown[];
  agent_integration?: unknown;
  workspaces?: unknown[];
  contributions?: { skills?: unknown[]; workspaces?: unknown[] } | null;
}

const NO_IDS: ReadonlySet<string> = new Set();
export const EMPTY_PLUGIN_CONTEXT: Omit<PluginItemsContext, "locale"> = {
  activeIds: NO_IDS,
  openedIds: NO_IDS,
};

/** 插件记录状态 → 不可用原因；已启用为 null。停用中 / 卸载中等过渡态按停用画。 */
export function pluginStatusReason(status: string): CapabilityReason | null {
  if (status === PLUGIN_STATUS_ENABLED) return null;
  if (status === PLUGIN_STATUS_ENABLING) return CAPABILITY_REASON.PLUGIN_ENABLING;
  if (status === PLUGIN_STATUS_FAILED) return CAPABILITY_REASON.PLUGIN_FAILED;
  return CAPABILITY_REASON.PLUGIN_DISABLED;
}

function declaresWorkspace(shape: PluginManifestShape): boolean {
  return (shape.contributions?.workspaces ?? shape.workspaces ?? []).length > 0;
}

function hasWorkerSkill(shape: PluginManifestShape): boolean {
  const hasSkill =
    Boolean(shape.agent_integration) || (shape.contributions?.skills ?? []).length > 0;
  return (shape.workers ?? []).length > 0 && hasSkill;
}

/** 每个插件的第一个可打开工作区。 */
function firstWorkspaces(records: PluginRecord[]): Map<string, AvailablePluginWorkspace> {
  const out = new Map<string, AvailablePluginWorkspace>();
  for (const definition of mapAvailablePluginWorkspaces(records)) {
    if (!out.has(definition.pluginId)) out.set(definition.pluginId, definition);
  }
  return out;
}

export function pluginItems(
  records: readonly PluginRecord[],
  { locale, activeIds, openedIds, openWindows = [] }: PluginItemsContext,
): CapabilityItem[] {
  const list = [...records];
  const conversation = new Set(mapActivatablePlugins(list).map((plugin) => plugin.pluginId));
  const workspaces = firstWorkspaces(list);
  const seen = new Set<string>();
  return list.flatMap((record) => {
    const pluginId = record.plugin_id;
    if (seen.has(pluginId)) return [];
    const shape = record.manifest as PluginManifestShape;
    const reason = pluginStatusReason(record.status);
    const workspace = workspaces.get(pluginId);
    let access: PluginAccess;
    let active = false;
    if (reason === null && conversation.has(pluginId)) {
      access = "conversation";
      active = activeIds.has(pluginId);
    } else if (reason === null && workspace) {
      access = "workspace";
      active = workspace.launchWindowId
        ? findOpenWindow(openWindows, pluginId, workspace.launchWindowId) !== undefined
        : openedIds.has(pluginId);
    } else if (reason !== null && (declaresWorkspace(shape) || hasWorkerSkill(shape))) {
      access = declaresWorkspace(shape) ? "workspace" : "conversation";
    } else {
      return [];
    }
    const manifest = record.manifest;
    const display = {
      name: manifest.name,
      displayName: manifest.display_name ?? undefined,
      description: manifest.description ?? "",
      i18n: manifest.i18n ?? undefined,
    };
    const ref = buildCapabilityRef({
      kind: CAPABILITY_KIND.PLUGIN,
      title: pluginDisplayName(display, locale),
      target: pluginId,
    });
    if (!ref) return [];
    seen.add(pluginId);
    return [
      {
        ref,
        description: pluginDescription(display, locale),
        reason,
        notice: null,
        active,
        pluginAccess: access,
        ...(workspace && access === "workspace" ? { workspace } : {}),
      },
    ];
  });
}

/** 是没在本对话里打开过的工作区条目：选中时要先打开工作区再插入。 */
export function needsWorkspaceOpen(item: CapabilityItem): boolean {
  return (
    item.pluginAccess === "workspace" && item.reason === null && !item.active && !!item.workspace
  );
}

/** 本对话里已经打开（会话在、锚点指向本对话）的工作区插件 id。 */
export function openedWorkspacePluginIds(
  sessions: Readonly<Record<string, PluginWorkspaceEntry>>,
  surfaceAnchors: Readonly<Record<string, string>>,
  threadKey: string,
): Set<string> {
  const ids = new Set<string>();
  for (const [leafId, entry] of Object.entries(sessions)) {
    if (surfaceAnchors[leafId] === threadKey) ids.add(entry.definition.pluginId);
  }
  return ids;
}
