/**
 * 插件悬停卡的「接入方式」一行（稿第 3 节）：与「/」菜单同一口径（`capabilityPluginSources`）。
 *
 * - 对话插件：常驻 / 按需；按需且本对话已点亮写「按需 · 本对话已接入」；
 * - 工作区插件：工作区；本对话已经打开写「工作区 · 本对话已打开」。外置窗口插件以主窗口开着
 *   算已打开（与「/」菜单一致）。
 * 只读插件点亮 / 工作区两个 store 的现有状态；只有条目是外置窗口插件时才向宿主读打开中的窗口。
 */
import { useMemo } from "react";
import {
  activationMode,
  usePluginActivationStore,
  type PluginActivationState,
} from "../../../plugin-workspace/pluginActivationStore";
import type { PluginWindowInfo } from "../../../../platform/pluginWindows";
import { findOpenWindow, useOpenPluginWindows } from "../../../plugin-window/useOpenPluginWindows";
import { usePluginWorkspaceStore } from "../../../plugin-workspace/pluginWorkspaceStore";
import type { PluginWorkspaceEntry } from "../../../plugin-workspace/pluginWorkspaceEntries";
import { openedWorkspacePluginIds } from "../catalog/capabilityPluginSources";
import type { CapabilityItem } from "../catalog/capabilitySources";
import { PLUGIN_MODE_RESIDENT } from "../ref/constants";

export type PluginAccessLabel =
  | "resident"
  | "onDemand"
  | "onDemandActive"
  | "workspace"
  | "workspaceOpened";

export interface PluginAccessState {
  modes: PluginActivationState["modes"];
  /** 本对话点亮的按需插件。 */
  activated: readonly string[];
  /** 本对话里已经打开工作区的插件。 */
  openedIds: ReadonlySet<string>;
  /** 当前打开中的插件窗口；缺省视为都没开。 */
  openWindows?: readonly PluginWindowInfo[];
}

function workspaceOpened(item: CapabilityItem, state: PluginAccessState): boolean {
  const pluginId = item.ref.target;
  const launchWindowId = item.workspace?.launchWindowId;
  if (launchWindowId) {
    return findOpenWindow(state.openWindows ?? [], pluginId, launchWindowId) !== undefined;
  }
  return state.openedIds.has(pluginId);
}

/** 条目 → 接入方式；不是插件条目或找不到时为 null。 */
export function pluginAccessOf(
  item: CapabilityItem | null,
  state: PluginAccessState,
): PluginAccessLabel | null {
  if (!item?.pluginAccess) return null;
  const pluginId = item.ref.target;
  if (item.pluginAccess === "workspace") {
    return workspaceOpened(item, state) ? "workspaceOpened" : "workspace";
  }
  if (activationMode(state, pluginId) === PLUGIN_MODE_RESIDENT) return "resident";
  return state.activated.includes(pluginId) ? "onDemandActive" : "onDemand";
}

const NO_ACTIVATED: readonly string[] = [];
const NO_SESSIONS: Readonly<Record<string, PluginWorkspaceEntry>> = {};

/** `threadKey` 缺省时不看本对话状态（只分常驻 / 按需 / 工作区）。 */
export function usePluginAccess(
  item: CapabilityItem | null,
  threadKey: string | undefined,
): PluginAccessLabel | null {
  const modes = usePluginActivationStore((s) => s.modes);
  const activated = usePluginActivationStore((s) =>
    threadKey ? (s.activatedByThread[threadKey] ?? NO_ACTIVATED) : NO_ACTIVATED,
  );
  const anchors = usePluginActivationStore((s) => s.surfaceAnchors);
  const sessions = usePluginWorkspaceStore((s) => (threadKey ? s.sessions : NO_SESSIONS));
  const openedIds = useMemo(
    () => openedWorkspacePluginIds(sessions, anchors, threadKey ?? ""),
    [sessions, anchors, threadKey],
  );
  const openWindows = useOpenPluginWindows(Boolean(item?.workspace?.launchWindowId));
  return pluginAccessOf(item, { modes, activated, openedIds, openWindows });
}
