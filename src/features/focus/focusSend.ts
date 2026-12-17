/**
 * 在专注对话里自动发一轮：画面 / 终端变化（`focusAutoTurn`）与远端来话（`focusRemoteRelay`）
 * 共用。草稿对话只在草稿正显示时发：发出即变成真实对话，与手动发送同一条路。
 */
import { UI_MODE_FOCUS } from "../../entities/chat/modeTiers";
import type { ImageAttachment } from "../../entities/chat/types";
import { useChatStore } from "../../stores/chatStore";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { bindingsForThread } from "../plugin-workspace/agentBindings";
import { DRAFT_FOCUS_KEY } from "./focusStore";

export const focusThreadOf = (key: string): string | null => (key === DRAFT_FOCUS_KEY ? null : key);

/** 对话正在回答、模式边界在转换、或草稿不在前台：现在不能发。 */
export function focusThreadBusy(key: string): boolean {
  const chat = useChatStore.getState();
  const tid = focusThreadOf(key);
  if (tid === null) return chat.activeThreadId !== null;
  return Boolean(chat.streamingByThread[tid] || chat.modeTransitioningByThread?.[tid]);
}

export async function sendFocusTurn(
  key: string,
  content: string,
  imageAttachments: ImageAttachment[] = [],
): Promise<void> {
  const tid = focusThreadOf(key);
  const models = useModelStore.getState();
  const modelKey = resolveThreadModelKey(models, tid);
  const pluginBindings = bindingsForThread(tid);
  await useChatStore.getState().sendMessage({
    threadId: tid ?? undefined,
    content,
    modelKey,
    chatMode: UI_MODE_FOCUS,
    imageAttachments: imageAttachments.length > 0 ? imageAttachments : undefined,
    enableThinking: resolveThreadThinking(models, tid),
    reasoningEffort: resolveThreadEffort(models, tid, modelKey) ?? undefined,
    pluginBindings: pluginBindings.length > 0 ? pluginBindings : undefined,
  });
}
