/**
 * N7 铃铛里等你处理的企业通知（审批、额度申请等，系统通知方案第 2、4、8 节）：通知快照里新出现的
 * `category=action`、`state=pending` 的通知，每条一个 tag `notice:<通知 id>`，标题「N 条通知等你处理」，
 * 正文是这条通知的标题。处理了、被撤回了（离开待处理）就撤回系统通知、移出提示条。
 *
 * 同事转发和派出任务状态那几类（`share.*`）已由 `useShareEntryEffects` 提醒，这里不算。第一次拿到快照
 * 只记下。点击打开消息面板并定位到这一条；消息面板开着时不提醒。个人身份没有企业通知，自然不触发。
 */
import { retractDesktopNotification } from "../../platform/notification";
import {
  COLLEAGUE_NOTIFY_EVENT,
  colleagueNotifyRule,
} from "../collab/colleague-notify/notifyRules";
import { colleagueToastOptions } from "../collab/colleague-notify/toastOptions";
import { TEAM_SHARE } from "../../flavor/teamShare";
import { TASK_STATUS_NOTIFICATION_KIND } from "../issues/colleague/sentTaskNotice";
import { NOTIFICATION_CATEGORY_ACTION } from "../notifications/constants";
import { useNotificationStore, type NotificationEntry } from "../notifications/notificationStore";
import { createAppearWatcher } from "./appearWatcher";
import { NOTIFY_PLACE_KIND } from "./notifyPlaces";
import { OS_NOTIFY_TAG } from "./osNotifyConstants";
import { registerOsNotifyReset } from "./osNotifyReset";
import { notifySnippet, OS_NOTIFY_I18N, osNotifyText } from "./osNotifyText";
import { noticeTarget } from "./osNotifyTargets";
import { useOsStripStore } from "./osStripStore";
import { remindOnce, shouldRemindHere } from "./remindOnce";

const EVENT = COLLEAGUE_NOTIFY_EVENT.NOTICE_ACTION;
/** 宿主 `NotificationItem.state` 的「待处理」。 */
const NOTICE_STATE_PENDING = "pending";

export function isPendingNotice(entry: NotificationEntry): boolean {
  return (
    !entry.deleted &&
    entry.category === NOTIFICATION_CATEGORY_ACTION &&
    entry.state === NOTICE_STATE_PENDING &&
    !TEAM_SHARE.isNotificationKind(entry.kind) &&
    entry.kind !== TASK_STATUS_NOTIFICATION_KIND
  );
}

function entryTime(entry: NotificationEntry): number {
  const parsed = Date.parse(entry.created_at ?? "");
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

async function remindNotice(entry: NotificationEntry, pendingCount: number): Promise<void> {
  const tag = OS_NOTIFY_TAG.notice(entry.id);
  const title = notifySnippet(entry.title);
  await remindOnce({
    place: { kind: NOTIFY_PLACE_KIND.MESSAGES },
    title: osNotifyText(OS_NOTIFY_I18N.NOTICE_ACTION, { count: pendingCount }),
    body: title,
    target: noticeTarget(entry.id),
    options: colleagueToastOptions(EVENT, { dedupeKey: tag, tag }),
    strip: { key: tag, kind: EVENT, source: "", text: title, at: entryTime(entry), stamp: tag },
  });
}

function forgetNotices(ids: readonly string[]): void {
  const tags = ids.map((id) => OS_NOTIFY_TAG.notice(id));
  useOsStripStore.getState().remove(tags);
  ids.forEach((id, index) => void retractDesktopNotification(tags[index]!, noticeTarget(id)));
}

let pendingCount = 0;

const watcher = createAppearWatcher<NotificationEntry>(
  (entry) => entry.id,
  (entries) => {
    if (!shouldRemindHere() || !colleagueNotifyRule(EVENT).toast) return;
    for (const entry of entries) void remindNotice(entry, pendingCount);
  },
  forgetNotices,
);

registerOsNotifyReset(() => watcher.reset());

function observe(items: readonly NotificationEntry[], loaded: boolean): void {
  if (!loaded) return;
  const pending = items.filter(isPendingNotice);
  pendingCount = pending.length;
  watcher.observe(pending);
}

/** 订通知快照；返回取消函数。 */
export function watchPendingNotices(): () => void {
  const { items, loaded } = useNotificationStore.getState();
  observe(items, loaded);
  return useNotificationStore.subscribe((state, previous) => {
    if (state.items !== previous.items || state.loaded !== previous.loaded) {
      observe(state.items, state.loaded);
    }
  });
}
