/**
 * 「用户正在看那一处」的判定（系统通知方案第 3 节）：正在看就不提醒。
 *
 * - 待办页、远端控制页：一级页切走即卸载，由一级页容器上报当前页（`useReportNotifyPage`）；
 * - 消息面板：`notificationStore.panelOpen`；
 * - 对话：本窗口上报给宿主的展示列表（`displayedThreadsReport`）。
 *
 * 都要求本窗口有焦点：窗口不在前台时页面开着也算没在看。
 */
import { useEffect } from "react";
import { create } from "zustand";
import { useChatStore } from "../../stores/chatStore";
import {
  displayedThreadIds,
  isThreadDisplayed,
} from "../desktop-notification/displayedThreadsReport";
import { useNotificationStore } from "../notifications/notificationStore";

export const NOTIFY_PLACE_KIND = { PAGE: "page", MESSAGES: "messages", THREAD: "thread" } as const;

/** 提醒对应的「那一处」。 */
export type NotifyPlace =
  | { kind: typeof NOTIFY_PLACE_KIND.PAGE; page: NotifyPage }
  | { kind: typeof NOTIFY_PLACE_KIND.MESSAGES }
  | { kind: typeof NOTIFY_PLACE_KIND.THREAD; threadId: string };

/** 一级页里和提醒有关的两页（值同 `SidebarTab`）。 */
export const NOTIFY_PAGE = { ISSUES: "issues", REMOTE_CONTROL: "remote-control" } as const;
export type NotifyPage = (typeof NOTIFY_PAGE)[keyof typeof NOTIFY_PAGE];

interface NotifyPageState {
  /** 当前一级页（任意 `SidebarTab` 值）；不是上面两页时提醒照常。 */
  activePage: string | null;
}

export const useNotifyPageStore = create<NotifyPageState>()(() => ({ activePage: null }));

/** 一级页容器上报当前页；卸载（换渲染根）时清空。 */
export function useReportNotifyPage(activeTab: string): void {
  useEffect(() => {
    useNotifyPageStore.setState({ activePage: activeTab });
  }, [activeTab]);
  useEffect(() => () => useNotifyPageStore.setState({ activePage: null }), []);
}

export function windowHasFocus(): boolean {
  return typeof document !== "undefined" && document.hasFocus();
}

/** 本窗口有焦点，并且正停在这一处。 */
export function isWatchingPlace(place: NotifyPlace): boolean {
  if (!windowHasFocus()) return false;
  switch (place.kind) {
    case NOTIFY_PLACE_KIND.PAGE:
      return useNotifyPageStore.getState().activePage === place.page;
    case NOTIFY_PLACE_KIND.MESSAGES:
      return useNotificationStore.getState().panelOpen;
    case NOTIFY_PLACE_KIND.THREAD:
      return isThreadDisplayed(place.threadId);
  }
}

/**
 * 输入框上方的提示条此刻在不在屏幕上：本窗口展示着有内容、不是子代理的对话（和
 * `useColleagueStrip` 的显示条件一致）。不在时应用内提醒改用轻提示。
 */
export function isStripOnScreen(): boolean {
  const { segmentsByThread, subagentTabs } = useChatStore.getState();
  return displayedThreadIds().some(
    (id) => (segmentsByThread[id]?.length ?? 0) > 0 && !subagentTabs?.[id],
  );
}
