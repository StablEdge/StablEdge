import { useEffect } from "react";
import type { DesktopNotifyTarget } from "../../platform/events";
import { useChatStore } from "../../stores/chatStore";
import { THREAD_SWITCH_REASON } from "../../stores/chatActions/threadSwitchLog";
import { useConversationFindStore } from "../conversation-find/conversationFindStore";
import { listenNotifyActivation } from "./notifyActivation";

/**
 * 把系统通知的点击落到界面上。
 *
 * 宿主在 toast 点击回调里已经把主窗口拉回前台，但"任务完成"的卡片是哪条对话发的
 * 只有前端知道怎么展示：先回到聊天页（用户可能停在知识库 / 任务中心），再切到
 * 发通知的那个对话标签页。`switchThread` 会顺带打开未在标签栏的对话、清掉未读标记。
 * 目标带锚点（待确认的方案卡、本轮最后的回复）时，再走对话内查找的定位链路滚过去。
 * 只处理对话目标：会话目标（conversation）由消息面板自己的监听处理（useShareEntryEffects），
 * 未知 kind（旧前端遇到新宿主）同样忽略，不切对话。
 */
export function revealNotificationTarget(
  target: DesktopNotifyTarget,
  showChatPage: (target: DesktopNotifyTarget) => void,
) {
  if (target.kind !== "thread") return;
  showChatPage(target);
  if (target.segment_id) {
    useConversationFindStore.getState().requestReveal(target.thread_id, target.segment_id);
  }
  useChatStore.getState().switchThread(target.thread_id, THREAD_SWITCH_REASON.NOTIFICATION);
}

/**
 * `showChatPage` 由当前渲染根提供：工作区形态切到聊天页；岛形态（`IslandShell`）按目标
 * 是否为岛对话决定展开胶囊还是回工作区。两个渲染根互斥挂载，不会重复处理。
 */
export function useDesktopNotificationActivation(
  showChatPage: (target: DesktopNotifyTarget) => void,
): void {
  useEffect(
    () => listenNotifyActivation((target) => revealNotificationTarget(target, showChatPage)),
    [showChatPage],
  );
}
