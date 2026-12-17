/**
 * 新增提醒的常驻副作用（系统通知方案第 3、4 节），挂在 `MessageCenterEffects`，浮层关着也跟随宿主：
 *
 * - 各来源：新待办（N1、N2，由待接受列表交过来）、逾期汇总（N3）、跨对话待答（N4）、渠道待批准与
 *   来信（N5、N6）、企业待处理通知（N7）；
 * - 归零：应用回到前台时信息类的组归零；打开待办页清新待办和逾期，打开远端控制页清渠道待批准；
 * - 点击：系统通知或应用内「查看」点了本模块的目标，去远端控制页或消息面板，同目标的组归零、
 *   提示条里同目标的条目拿掉。
 * - 企业通知内容上限：启动读一次再订变化（`notifyPolicyReader`）。
 * - 登记「本窗口是否正看着某个对话」，系统通知发前再看一眼（用户 12-09 定乙）；应用回到前台时撤回
 *   展示着的对话的「已回复」通知。
 *
 * 各来源只在主窗口提醒（`shouldRemindHere`），这里每个窗口都挂，点击落在哪个窗口就在哪个窗口切页。
 */
import { useEffect } from "react";
import { setLocalWatchingCheck, type DesktopNotifyTarget } from "../../platform/notification";
import { openMessagePanelAt } from "../messages/panel-focus/messagePanelFocusStore";
import {
  displayedThreadIds,
  isWatchingThreadHere,
} from "../desktop-notification/displayedThreadsReport";
import { listenNotifyActivation } from "../desktop-notification/notifyActivation";
import { retractSeenReplies } from "../desktop-notification/replyNotifications";
import { setFreshPendingHandler } from "../issues/intake/intakeNotify";
import { requestRemoteControlPage } from "../remote-control/remoteControlPageRequestStore";
import { watchChannelEvents } from "./channelReminders";
import {
  clearForegroundGroups,
  clearGroup,
  clearGroupsForTarget,
  clearGroupsWithPrefix,
} from "./notifyGroups";
import { NOTIFY_PAGE, useNotifyPageStore } from "./notifyPlaces";
import { watchPendingNotices } from "./noticeReminder";
import { watchNotifyPolicy } from "./notifyPolicyReader";
import { OS_NOTIFY_TAG, OS_NOTIFY_TAG_PREFIX } from "./osNotifyConstants";
import { channelPeerProviderOf, noticeIdOf, noticeTargetId } from "./osNotifyTargets";
import { useOsStripStore } from "./osStripStore";
import { watchOverdueDigest } from "./overdueReminder";
import { watchPendingQuestions } from "./questionReminder";
import { remindTodoNew } from "./todoNewReminder";

/** 打开某一页时归零的组。 */
const PAGE_CLEARS: Readonly<Record<string, () => void>> = {
  [NOTIFY_PAGE.ISSUES]: () => {
    clearGroup(OS_NOTIFY_TAG.TODO_NEW);
    clearGroupsWithPrefix(OS_NOTIFY_TAG_PREFIX.TODO_OVERDUE);
  },
  [NOTIFY_PAGE.REMOTE_CONTROL]: () => clearGroupsWithPrefix(OS_NOTIFY_TAG_PREFIX.CHANNEL_PEER),
};

/** 回到前台：信息类的组归零，展示着的对话的「已回复」通知撤回。 */
function onWindowFocus(): void {
  clearForegroundGroups();
  retractSeenReplies(displayedThreadIds());
}

function sameTarget(left: DesktopNotifyTarget, right: DesktopNotifyTarget): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 点了通知（系统通知或应用内「查看」）。 */
export function handleOsNotifyActivated(target: DesktopNotifyTarget): void {
  clearGroupsForTarget(target);
  const strip = useOsStripStore.getState();
  const done = strip.entries.filter((entry) => sameTarget(entry.target, target));
  if (done.length > 0) strip.remove(done.map((entry) => entry.key));
  if (channelPeerProviderOf(target) !== null) {
    requestRemoteControlPage(null);
    return;
  }
  const noticeId = noticeIdOf(target);
  // 会话 id 写本模块的目标 id：消息面板认不出这个前缀，只按通知 id 定位到这一行。
  if (noticeId !== null) {
    openMessagePanelAt({ conversationId: noticeTargetId(noticeId), notificationId: noticeId });
  }
}

export function useOsNotifyEffects(): void {
  useEffect(() => {
    const offs = [
      setFreshPendingHandler((items) => void remindTodoNew(items)),
      watchOverdueDigest(),
      watchPendingQuestions(),
      watchChannelEvents(),
      watchPendingNotices(),
      watchNotifyPolicy(), // 企业通知内容上限（R9），每个窗口都要：设置页据此锁住。
      listenNotifyActivation(handleOsNotifyActivated),
      // 系统通知发前后各看一眼本窗口：刚切过去、展示列表还没报到宿主时不误弹。
      setLocalWatchingCheck(isWatchingThreadHere),
      useNotifyPageStore.subscribe((state, previous) => {
        if (state.activePage !== previous.activePage && state.activePage !== null) {
          PAGE_CLEARS[state.activePage]?.();
        }
      }),
    ];
    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.removeEventListener("focus", onWindowFocus);
      for (const off of offs) off();
    };
  }, []);
}
