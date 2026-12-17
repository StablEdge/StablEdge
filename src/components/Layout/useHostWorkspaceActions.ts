import { useEffect } from "react";
import {
  emitPluginWorkspaceAgentEvent,
  sendThreadKey,
  usePluginWorkspaceStore,
} from "../../features/plugin-workspace";
import { EVENT, type PluginWorkspaceActionEvent } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useEditorStore } from "../../stores/editorStore";
import { browserTabId } from "../../stores/editorTabs";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_EDITOR_PANEL_HIDDEN } from "./layoutPrefs";

type PluginWorkspaceAction = PluginWorkspaceActionEvent;

function findPluginDefinition(pluginId: string, workspaceId: string) {
  return usePluginWorkspaceStore
    .getState()
    .available.find((item) => item.pluginId === pluginId && item.workspace.id === workspaceId);
}

function closePluginWorkspace(action: PluginWorkspaceAction): void {
  const state = usePluginWorkspaceStore.getState();
  const entries = Object.entries(state.sessions);
  if (action.instance_id) {
    const leafId = entries.find(
      ([, entry]) => entry.session.instance_id === action.instance_id,
    )?.[0];
    if (leafId) void state.close(leafId);
  } else if (action.plugin_id && action.workspace_id) {
    const leafId = entries.find(
      ([, entry]) =>
        entry.session.plugin_id === action.plugin_id &&
        entry.session.workspace_id === action.workspace_id,
    )?.[0];
    if (leafId) void state.close(leafId);
  } else {
    void state.closeAll();
  }
}

async function openPluginWorkspace(
  pluginId: string,
  workspaceId: string,
  placement: NonNullable<PluginWorkspaceAction["placement"]>,
  threadId: PluginWorkspaceAction["thread_id"],
  showChat: () => void,
): Promise<void> {
  let definition = findPluginDefinition(pluginId, workspaceId);
  if (!definition) {
    await usePluginWorkspaceStore.getState().refresh();
    definition = findPluginDefinition(pluginId, workspaceId);
  }
  // launch=window 的插件没有面板（Q93），而开窗必须是用户手势：宿主 / Agent 发起的 open 既不开窗、
  // 也不渲染面板、不切页，只记日志。这是异步事件（Rust 已返回 accepted），没有回传 Agent 的通道。
  if (definition?.launchWindowId) {
    logger.warn(HOST_OPEN_LAUNCH_WINDOW_SKIPPED, {
      pluginId,
      workspaceId,
      windowId: definition.launchWindowId,
    });
    return;
  }
  showChat();
  if (definition) {
    await usePluginWorkspaceStore.getState().open(definition, placement, sendThreadKey(threadId));
  }
}

/** 非手势 open 遇到 launch=window 插件时的日志文案。 */
export const HOST_OPEN_LAUNCH_WINDOW_SKIPPED =
  "[plugin-workspace] host open skipped: plugin opens as a standalone window and needs a user click";

/**
 * 宿主下发的工作区动作：Agent 浏览器工具开 / 关标签页，插件工作区的开 / 关 / 转发事件。
 * 需要露出对话工作区的动作先经 `showChat` 切回聊天页。
 */
export function useHostWorkspaceActions(showChat: () => void): void {
  useEffect(() => {
    const openOff = listenHostEvent(EVENT.HOST.BROWSER_TOOL_OPEN_REQUESTED, (event) => {
      const { tab_id: tabId, url, activate } = event.payload;
      showChat();
      useUiPreferences.getState().set(PREF_KEY_EDITOR_PANEL_HIDDEN, "0");
      useEditorStore.getState().openBrowserTab({ url, uuid: tabId, activate, forceNew: true });
    });
    const closeOff = listenHostEvent(EVENT.HOST.BROWSER_TOOL_CLOSE_REQUESTED, (event) => {
      useEditorStore.getState().closeTab(browserTabId(event.payload.tab_id));
    });
    const pluginOff = listenHostEvent(EVENT.HOST.PLUGIN_WORKSPACE_ACTION, (event) => {
      const action = event.payload;
      if (action.action === "close") {
        closePluginWorkspace(action);
        return;
      }
      if (action.action === "emit" && action.plugin_id && action.workspace_id && action.event) {
        emitPluginWorkspaceAgentEvent({
          instanceId: action.instance_id ?? undefined,
          pluginId: action.plugin_id,
          workspaceId: action.workspace_id,
          event: action.event,
          payload: action.payload,
        });
        return;
      }
      if (action.action === "open" && action.plugin_id && action.workspace_id && action.placement) {
        void openPluginWorkspace(
          action.plugin_id,
          action.workspace_id,
          action.placement,
          action.thread_id,
          showChat,
        );
      }
    });
    return () => {
      for (const off of [openOff, closeOff, pluginOff]) void off.then((dispose) => dispose());
    };
  }, [showChat]);
}
