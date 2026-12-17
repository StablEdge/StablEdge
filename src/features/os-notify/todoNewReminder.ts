/**
 * N1、N2 新待办（系统通知方案第 2、4、14 节）：待接受列表里新出现的单，Agent 提议的、成员和各平台派来
 * 的都算（判定见 `intakeNotify.freshPendingItems`）。
 *
 * 同组 tag `todo-new`：组里件数累加，标题按来源写「Agent 新建了 N 条待办」「GitHub 来了 N 条新待办」，
 * 来源不止一种时写「N 条新待办」；正文是最新一条，件数大于 1 时写「最新：…」。点击件数为 1 时去这条单，
 * 多于 1 时去待接受总览。
 *
 * 走系统通知、轻提示或用户正停在待办页时，这些单在提示条里记为已看过，回到对话不再提醒一次。
 */
import type { IntakeItem } from "../../generated/commands";
import {
  pendingNotifyTarget,
  pendingOverviewTarget,
} from "../collab/colleague-notify/issueNotifyTarget";
import {
  COLLEAGUE_NOTIFY_EVENT,
  colleagueNotifyRule,
} from "../collab/colleague-notify/notifyRules";
import { colleagueToastOptions } from "../collab/colleague-notify/toastOptions";
import { useColleagueStripStore } from "../chat/colleague-strip/stripStore";
import { INTAKE_SOURCE_KEY_PREFIX } from "../issues/intake/constants";
import { intakeHeadline } from "../issues/intake/intakeLogic";
import { intakeNotifyDedupeKey, issueT } from "../issues/intake/intakeNotify";
import { AGENT_INTAKE_SOURCE } from "../issues/pending/pendingItemConstants";
import { bumpGroup, clearGroup, groupCount } from "./notifyGroups";
import { NOTIFY_PAGE, NOTIFY_PLACE_KIND } from "./notifyPlaces";
import { OS_NOTIFY_TAG } from "./osNotifyConstants";
import { registerOsNotifyReset } from "./osNotifyReset";
import { notifySnippet, OS_NOTIFY_I18N, osNotifyText } from "./osNotifyText";
import { REMIND_ROUTE, remindOnce, shouldRemindHere, type RemindRoute } from "./remindOnce";

const EVENT = COLLEAGUE_NOTIFY_EVENT.INTAKE_NEW;
/** 组里出现过的来源；组归零后从头记。 */
const groupSources = new Set<string>();

registerOsNotifyReset(() => groupSources.clear());

/** 这几条路都算「提醒过了」：提示条里不再当新到达。 */
const REMINDED_ROUTES: ReadonlySet<RemindRoute> = new Set([
  REMIND_ROUTE.SYSTEM,
  REMIND_ROUTE.WATCHING,
]);

function todoNewTitle(count: number): string {
  if (groupSources.size !== 1) return osNotifyText(OS_NOTIFY_I18N.TODO_NEW_MIXED, { count });
  const [source] = groupSources;
  if (source === AGENT_INTAKE_SOURCE) return osNotifyText(OS_NOTIFY_I18N.TODO_NEW_AGENT, { count });
  return osNotifyText(OS_NOTIFY_I18N.TODO_NEW_SOURCE, {
    count,
    source: issueT(`${INTAKE_SOURCE_KEY_PREFIX}${source}`),
  });
}

function todoNewBody(latest: IntakeItem, count: number): string {
  const title = intakeHeadline(latest);
  return notifySnippet(count > 1 ? osNotifyText(OS_NOTIFY_I18N.TODO_NEW_LATEST, { title }) : title);
}

/** 最新的一条：按到达时间，同时到的取列表里靠后的。 */
function latestOf(items: readonly IntakeItem[]): IntakeItem | undefined {
  return items.reduce<IntakeItem | undefined>(
    (latest, item) => (!latest || item.createdAt >= latest.createdAt ? item : latest),
    undefined,
  );
}

export async function remindTodoNew(items: readonly IntakeItem[]): Promise<void> {
  const latest = latestOf(items);
  if (!latest || !shouldRemindHere() || !colleagueNotifyRule(EVENT).toast) return;
  if (groupCount(OS_NOTIFY_TAG.TODO_NEW) === 0) groupSources.clear();
  for (const item of items) groupSources.add(item.source);
  const now = Date.now();
  const provisional = groupCount(OS_NOTIFY_TAG.TODO_NEW) + items.length;
  const target = provisional > 1 ? pendingOverviewTarget() : pendingNotifyTarget(latest.id);
  const count = bumpGroup({
    tag: OS_NOTIFY_TAG.TODO_NEW,
    by: items.length,
    now,
    target,
    clearOnForeground: true,
  });
  const route = await remindOnce({
    place: { kind: NOTIFY_PLACE_KIND.PAGE, page: NOTIFY_PAGE.ISSUES },
    title: todoNewTitle(count),
    body: todoNewBody(latest, count),
    target,
    options: colleagueToastOptions(EVENT, {
      dedupeKey: intakeNotifyDedupeKey(latest.id),
      tag: OS_NOTIFY_TAG.TODO_NEW,
    }),
  });
  if (REMINDED_ROUTES.has(route)) {
    useColleagueStripStore.getState().markIntakeRead(items.map((item) => item.id));
  }
  // 正停在待办页：用户看得到，组不计数。
  if (route === REMIND_ROUTE.WATCHING) clearGroup(OS_NOTIFY_TAG.TODO_NEW);
}
