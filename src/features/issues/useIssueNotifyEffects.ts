/**
 * 待办相关系统通知的常驻副作用（和同事转发的那份一起挂在 `MessageCenterEffects`）：
 * 1. 跟随通知快照，对「我派出的任务被接受、交回、拒绝」弹出 / 收回系统通知（判定见
 *    `colleague/sentTaskNotice.ts`）；
 * 2. 点击带任务目标的系统通知（上面这种，以及「已自动接收」只有一条时）→ 打开待办页并选中这条任务；
 *    点击「待接受」来新单的通知 → 只打开待办页总览；
 * 3. 同事转发的同步域有变化时（对方接受、交回、拒绝、验收，UB 都会推进它）节流拉一次在途派任务（派出和接收）的远端状态，
 *    点开通知时列表里的状态已经是新的。节流和「有没有在途任务」的判断都在 `colleagueSync.ts`。
 * 快照被 reset（作用域切换）后的第一次快照作为基线，不弹历史未读。
 */
import { useEffect } from "react";
import { isTauriRuntime } from "../../platform/invoke";
import type { DesktopNotifyTarget } from "../../platform/notification";
import {
  isPendingActivationTarget,
  issueIdFromActivationTarget,
  overdueFromActivationTarget,
} from "../collab/colleague-notify/issueNotifyTarget";
import { listenNotifyActivation } from "../desktop-notification/notifyActivation";
import { TEAM_SHARE } from "../../flavor/teamShare";
import { useNotificationStore, type NotificationEntry } from "../notifications/notificationStore";
import { syncColleagueTasksOnChange } from "./colleague/colleagueSync";
import { planSentTaskToasts } from "./colleague/sentTaskNotice";
import {
  findSentIssue,
  retractSentTaskToast,
  sendSentTaskToast,
  sentTaskToastTarget,
} from "./colleague/sentTaskToast";
import { useIssuesPageRequestStore } from "./issuesPageRequestStore";
import { useIssuesStore } from "./issuesStore";
import { DEFAULT_ISSUE_LIST_VIEW } from "./list/constants";

/** 一次快照变化的处理；导出供测试直接驱动。 */
export function createSentTaskToastTracker() {
  let seen: Set<string> | null = null;
  /** 已弹出的通知 id → 发送时用的目标（收回时要传同一个）。 */
  const shown = new Map<string, DesktopNotifyTarget | undefined>();

  return function onItems(items: readonly NotificationEntry[], baseline: boolean): void {
    if (baseline) {
      seen = null;
      for (const [id, target] of shown) retractSentTaskToast(id, target);
      shown.clear();
      return;
    }
    const plan = planSentTaskToasts(seen, items, new Set(shown.keys()));
    for (const id of plan.retract) {
      retractSentTaskToast(id, shown.get(id));
      shown.delete(id);
    }
    for (const notice of plan.send) {
      const issue = findSentIssue(useIssuesStore.getState().issues, notice.shareUuid);
      shown.set(notice.id, sentTaskToastTarget(issue));
      void sendSentTaskToast(notice, issue);
    }
    seen = new Set(items.map((item) => item.id));
  };
}

/**
 * 系统通知点击：目标是待办任务就请求打开待办页并选中它；目标是「待接受」里的新单（含合并后不带 id
 * 的）或逐期汇总，就只打开待办页总览（不点开这条单、不发任何命令，接不接受仍由用户在列表里决定）；
 * 对话、同事消息的目标忽略。导出供测试直接驱动。
 */
export function handleIssueNotificationActivated(target: unknown): void {
  const page = useIssuesPageRequestStore.getState();
  const issueId = issueIdFromActivationTarget(target);
  if (issueId) page.open({ issueId });
  else if (isPendingActivationTarget(target) || overdueFromActivationTarget(target)) {
    page.open({ tab: DEFAULT_ISSUE_LIST_VIEW });
  }
}

/** 同事转发的同步域变化：有在途的派任务（派出或接收）才拉，没登录时 `colleagueSync` 自己不发起。导出供测试驱动。 */
export function handleShareDomainChanged(): void {
  void syncColleagueTasksOnChange(useIssuesStore.getState().issues);
}

function isResetState(state: { revision: number; items: NotificationEntry[]; available: boolean }) {
  return state.revision === 0 && state.items.length === 0 && !state.available;
}

export function useIssueNotifyEffects(): void {
  useEffect(() => {
    const track = createSentTaskToastTracker();
    track([], true);
    return useNotificationStore.subscribe((state, before) => {
      if (state.items === before.items && state.revision === before.revision) return;
      track(state.items, isResetState(state));
    });
  }, []);

  useEffect(() => {
    // 非 Tauri 运行时（测试 / 纯浏览器预览）没有当前窗口对象，也不会有系统通知点击和宿主事件。
    if (!isTauriRuntime()) return undefined;
    const off = listenNotifyActivation(handleIssueNotificationActivated);
    const offShares = TEAM_SHARE.subscribeHostChanges(handleShareDomainChanged);
    return () => {
      offShares();
      off();
    };
  }, []);
}
