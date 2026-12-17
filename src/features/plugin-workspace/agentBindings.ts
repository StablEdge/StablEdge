/**
 * 发送消息时签给 Agent 的工作区插件绑定。
 *
 * 插件块挂在全局布局树上，所有对话都看得见它；但它只属于锚定的那个对话（在哪个对话里
 * 打开就锚在哪），别的对话发消息不会带上它，避免一个对话打开的插件溢出到其它对话。
 */
import type { PluginBindingPayload } from "../../entities/chat/types";
import type { SendMessageOptions } from "../../entities/chat/segmentTypes";
import type { QueuedSendOptions } from "../../stores/queuedMessageStore";
import { useChatStore } from "../../stores/chatStore";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { activationThreadKey, usePluginActivationStore } from "./pluginActivationStore";
import {
  usePluginWorkspaceStore,
  type PluginWorkspaceEntry,
  type PluginWorkspaceState,
} from "./pluginWorkspaceStore";

/** 一个可随消息绑定给 Agent 的插件块，以及用户是否手动解绑了它。 */
export interface AgentBindableEntry {
  leafId: WorkspaceLeafId;
  entry: PluginWorkspaceEntry;
  disabled: boolean;
}

/** `agentBindableEntries` / `collectAgentBindings` 消费的最小状态切片。 */
export type AgentBindingSlice = Pick<
  PluginWorkspaceState,
  "sessions" | "focusedLeafId" | "bindingDisabled"
> & {
  /** leafId → 锚定的对话键（见 `pluginActivationStore.surfaceAnchors`）。 */
  anchors: Record<string, string>;
};

/**
 * 锚定在 `threadKey` 上、支持 Agent 集成且快照就绪的插件块，聚焦的排最前——多绑定时它是
 * primary。包含被用户手动解绑的块（`disabled: true`），供绑定芯片渲染切换态。
 */
export function agentBindableEntries(
  state: AgentBindingSlice,
  threadKey: string,
): AgentBindableEntry[] {
  const items = Object.entries(state.sessions)
    .filter(
      ([leafId, entry]) =>
        state.anchors[leafId] === threadKey &&
        entry.definition.agentIntegration !== null &&
        entry.snapshotVersion !== null,
    )
    .map(([leafId, entry]) => ({
      leafId: leafId as WorkspaceLeafId,
      entry,
      disabled: Boolean(state.bindingDisabled[leafId as WorkspaceLeafId]),
    }));
  items.sort((a, b) => {
    if (a.leafId === state.focusedLeafId) return -1;
    if (b.leafId === state.focusedLeafId) return 1;
    return 0;
  });
  return items;
}

/** 发送消息时实际携带的绑定列表；首个为 primary（聚焦块）。 */
export function collectAgentBindings(
  state: AgentBindingSlice,
  threadKey: string,
): PluginBindingPayload[] {
  return agentBindableEntries(state, threadKey)
    .filter((item) => !item.disabled)
    .map(({ entry }) => ({
      kind: "surface" as const,
      instance_id: entry.session.instance_id,
      plugin_id: entry.session.plugin_id,
      plugin_version: entry.definition.pluginVersion,
      workspace_id: entry.session.workspace_id,
      snapshot_version: entry.snapshotVersion as number,
      skill_name: `plugin.${entry.session.plugin_id}`,
    }));
}

/** 与 `sendMessage` 一致：没指定对话时落到当前活动对话，再没有就是新对话草稿。 */
export function sendThreadKey(threadId: string | null | undefined): string {
  return activationThreadKey(threadId || useChatStore.getState().activeThreadId);
}

/** 当前状态下，发往 `threadId` 的消息该带哪些工作区插件绑定。 */
export function bindingsForThread(threadId: string | null | undefined): PluginBindingPayload[] {
  const { sessions, focusedLeafId, bindingDisabled } = usePluginWorkspaceStore.getState();
  const anchors = usePluginActivationStore.getState().surfaceAnchors;
  return collectAgentBindings(
    { sessions, focusedLeafId, bindingDisabled, anchors },
    sendThreadKey(threadId),
  );
}

/**
 * 在真正发送的那一刻签发插件绑定：锚定在目标对话、且未被用户在芯片上解绑的插件块，聚焦的
 * 排最前作为 primary。空列表时省略字段，宿主与 sidecar 都按未绑定处理。
 */
export function withPluginBindings(options: QueuedSendOptions): SendMessageOptions {
  const pluginBindings = bindingsForThread(options.threadId);
  return pluginBindings.length > 0 ? { ...options, pluginBindings } : options;
}
