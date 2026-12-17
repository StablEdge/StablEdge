import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { visibleChatThreadIds } from "../../stores/chatActions/chatGroupActions";
import {
  resolveChatPaneVisibility,
  useChatPaneHiddenFlags,
} from "../chat-workspace/chatPaneVisibility";
import { retractSeenRepliesIfFocused } from "./replyNotifications";

/**
 * 把本窗口「当前展示的对话」告诉宿主，系统通知据此判断用户是否正盯着发通知的对话：
 * 窗口在前台并且正展示它就不弹，展示的是别的对话照样弹（判定见宿主
 * `commands::desktop_notification_view`）。每个窗口各自上报自己的那份，宿主按窗口登记。
 */

const NO_THREADS: readonly string[] = [];
/** 对话 id 不含换行，拿它拼去重键。 */
const KEY_SEPARATOR = "\n";

/** 上一次已送达宿主的列表；只在展示的对话变化时才发。 */
let lastReportedKey: string | null = null;

/**
 * 上报展示列表（空 = 没在展示任何对话）；与上次相同则跳过，失败后下次变化重试。
 * 用户切到的对话如果挂着「已回复」系统通知，顺手撤回。
 */
export function reportDisplayedThreads(threadIds: readonly string[]): void {
  const key = threadIds.join(KEY_SEPARATOR);
  if (key === lastReportedKey) return;
  retractSeenRepliesIfFocused(threadIds);
  lastReportedKey = key;
  invokeCmd(CMD.DESKTOP_NOTIFY_REPORT_VIEW, { threadIds: [...threadIds] }).catch((e: unknown) => {
    if (lastReportedKey === key) lastReportedKey = null;
    logger.warn("desktop_notify_report_view failed:", e);
  });
}

/** 本窗口此刻展示着的对话（最近一次上报的列表）；不在聊天页时为空。 */
export function displayedThreadIds(): readonly string[] {
  return lastReportedKey ? lastReportedKey.split(KEY_SEPARATOR) : NO_THREADS;
}

/** 本窗口此刻是否正展示该对话（最近一次上报的列表）；窗口是否在前台由调用方另判。 */
export function isThreadDisplayed(threadId: string): boolean {
  return displayedThreadIds().includes(threadId);
}

/**
 * 本窗口此刻是否正看着这个对话：有焦点并且展示着它（分栏里看得见的几栏都算）。
 * 系统通知发前再看一眼它，堵住「刚切过去、列表还没报到宿主」那一刻的误弹。
 */
export function isWatchingThreadHere(threadId: string): boolean {
  return typeof document !== "undefined" && document.hasFocus() && isThreadDisplayed(threadId);
}

/** 测试用：清掉去重状态。 */
export function resetDisplayedThreadsReport(): void {
  lastReportedKey = null;
}

/** 列表内容变化时上报；渲染根卸载（如工作区 ↔ 岛切换）时清空。 */
export function useReportDisplayedThreads(threadIds: readonly string[]): void {
  const key = threadIds.join(KEY_SEPARATOR);
  useEffect(() => {
    reportDisplayedThreads(key ? key.split(KEY_SEPARATOR) : NO_THREADS);
  }, [key]);
  useEffect(() => () => reportDisplayedThreads(NO_THREADS), []);
}

/**
 * 工作区形态：聊天页可见、对话栏没被隐藏时，上报各分栏的当前对话；
 * 停在别的一级页面 / 极简态 / 对话栏隐藏时上报空。
 */
export function useReportChatView(chatPageShown: boolean): void {
  const conversationShown = resolveChatPaneVisibility(useChatPaneHiddenFlags()).conversation;
  const threadIds = useChatStore(useShallow(visibleChatThreadIds));
  useReportDisplayedThreads(chatPageShown && conversationShown ? threadIds : NO_THREADS);
}
