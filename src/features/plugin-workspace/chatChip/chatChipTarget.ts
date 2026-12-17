/**
 * 包裹放到哪个输入框（草案 §3 落点）：
 * 1. 发起的插件面板锚在某个对话上（`pluginActivationStore.surfaceAnchors`），而这个对话正开在
 *    某一栏里，就放进那一栏；
 * 2. 否则放进当前聚焦栏的对话（聚焦栏的实时对话是 `activeThreadId`，没有就是新对话草稿）；
 * 3. 那一栏没有挂着的输入框时返回 null，由调用方报 `PLUGIN_CHAT_CHIP_NO_COMPOSER`，不悄悄丢。
 */
import { useChatStore } from "../../../stores/chatStore";
import { visibleChatThreadIds } from "../../../stores/chatActions/chatGroupActions";
import { composerForThread } from "../../chat/plugin-chip";
import { DRAFT_ACTIVATION_KEY, usePluginActivationStore } from "../pluginActivationStore";
import { usePluginWorkspaceStore } from "../pluginWorkspaceStore";
import { CHAT_CHIP_DRAFT_THREAD_ID } from "./constants";

/** `insertPluginChip` 的落点。 */
export interface ChatChipComposerTarget {
  threadId: string;
  editable: HTMLElement;
}

/** 对话 id → 包裹接口用的 threadId（草稿传空串）。 */
export function chatChipThreadId(threadId: string | null): string {
  return threadId ?? CHAT_CHIP_DRAFT_THREAD_ID;
}

/** 这个界面实例所在插件块锚定的对话；不是侧栏插件块、没有锚点或锚在草稿上时返回 null。 */
function anchoredThreadOf(instanceId: string): string | null {
  const { sessions } = usePluginWorkspaceStore.getState();
  const leafId = Object.entries(sessions).find(
    ([, entry]) => entry.session.instance_id === instanceId,
  )?.[0];
  if (!leafId) return null;
  const anchor = usePluginActivationStore.getState().surfaceAnchors[leafId];
  return anchor && anchor !== DRAFT_ACTIVATION_KEY ? anchor : null;
}

/** 桥方法的落点对话：面板锚定的对话开着就用它，否则用聚焦栏的对话（null = 草稿）。 */
export function chatChipTargetThread(instanceId: string | null): string | null {
  const chat = useChatStore.getState();
  const anchored = instanceId ? anchoredThreadOf(instanceId) : null;
  if (anchored && visibleChatThreadIds(chat).includes(anchored)) return anchored;
  return chat.activeThreadId;
}

/** 这个对话当前挂着的输入框；没有返回 null。 */
export function chatChipComposerTarget(threadId: string | null): ChatChipComposerTarget | null {
  const chipThreadId = chatChipThreadId(threadId);
  const editable = composerForThread(chipThreadId);
  return editable ? { threadId: chipThreadId, editable } : null;
}
