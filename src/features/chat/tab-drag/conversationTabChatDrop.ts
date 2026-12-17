/**
 * 「对话标签 → 聊天输入框」：把顶部对话标签栏里的一个标签拖出标签条、落进任意一栏的输入卡片，
 * 变成 `<conversation:...>` 引用 chip；子代理标签变成 `<subagent:...>` 引用。
 *
 * 标签条自带指针拖拽（栏内重排），这里只接它在标签条之外的 move / drop / end 回调，
 * 与编辑器标签的 `tabDropZone.ts` 同一套落点判定：只有落在输入框才消费，其余位置松手什么都不做。
 */
import type { ContextReference } from "../../../entities/chat";
import { SUBAGENT_THREAD_PREFIX } from "../../../entities/chat/workerTypes";
import { buildContextReference } from "../../../components/Chat/chatInput/contextReference";
import {
  deliverReferencesToChat,
  isOverChatDropzone,
  setChatDropActive,
} from "../../../platform/localFileDrag";

/** 标签 id + 展示标题 → 引用：子代理标签指向 worker id，其余指向对话 thread id。 */
export function chatReferenceFromConversationTab(
  tabId: string,
  title: string,
): ContextReference | null {
  if (tabId.startsWith(SUBAGENT_THREAD_PREFIX)) {
    const workerId = tabId.slice(SUBAGENT_THREAD_PREFIX.length);
    return buildContextReference({ kind: "sub_agent", title: title || workerId, target: workerId });
  }
  return buildContextReference({ kind: "conversation", title, target: tabId });
}

export function onConversationTabDragMove(x: number, y: number): void {
  setChatDropActive(isOverChatDropzone(x, y));
}

/** 松手：落在输入框才投递；返回是否已消费。 */
export function onConversationTabDrop(tabId: string, title: string, x: number, y: number): boolean {
  if (!isOverChatDropzone(x, y)) return false;
  setChatDropActive(false);
  const ref = chatReferenceFromConversationTab(tabId, title);
  return ref ? deliverReferencesToChat([ref]) : false;
}

export function onConversationTabDragEnd(): void {
  setChatDropActive(false);
}
