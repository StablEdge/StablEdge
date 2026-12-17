/** 同事提示条用例共用的样例和布置（仅测试引用）。同事转发的样例见 `stripShareFixtures.ts`。 */
import type { ChatSegment } from "../../../entities/chat/types";
import type { IntakeItem } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { useChatStore } from "../../../stores/chatStore";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { consumeMessagePanelFocus } from "../../messages/panel-focus/messagePanelFocusStore";
import { useIntakeStore } from "../../issues/intake/intakeStore";
import { intakeItem, intakeListing } from "../../issues/intake/intakeTestFixtures";
import { useIssuesPageRequestStore } from "../../issues/issuesPageRequestStore";
import { useIssuesStore } from "../../issues/issuesStore";
import { NOTIFICATION_OP_READ } from "../../notifications/constants";
import {
  useNotificationStore,
  type NotificationEntry,
} from "../../notifications/notificationStore";
import { useOsStripStore, type OsStripEntry } from "../../os-notify/osStripStore";
import { COLLEAGUE_NOTIFY_EVENT } from "../../collab/colleague-notify/notifyRules";
import { resetReadOnOpenForTest } from "../../notifications/readOnOpen";
import { isNotificationUnread } from "../../notifications/unreadRules";
import { useColleagueStripStore } from "./stripStore";

export const STRIP_THREAD = "t-strip";
/** 和各用例里 `requireAccountScopeToken` 的替身返回值一致。 */
const SCOPE_TOKEN = "scope-1";

const READ_AT = "2026-11-20T09:00:00Z";
const SNAPSHOT_REVISION = 2;

/** 当天 08:<minute>（UTC）的毫秒时间。 */
export function stripMinute(minute: number): number {
  return Date.UTC(2026, 10, 20, 8, minute);
}

/** 对话里的一条用户消息：有了它这个对话就不算空白新对话。 */
export function userSegment(threadId: string = STRIP_THREAD): ChatSegment {
  return {
    id: `${threadId}-seg-1`,
    threadId,
    turnId: "turn-1",
    seqNo: 1,
    createdAt: 1,
    role: "user",
    segType: "user",
    content: "你好",
  };
}

/** 提醒名单里的外部人员发来的单（不折叠）。 */
export function watchedIntakeItem(id: string, overrides: Partial<IntakeItem> = {}): IntakeItem {
  return intakeItem({ id, actorTrust: "external", notifyQuiet: false, ...overrides });
}

/** 系统通知那一套转进来的一条待答问题提醒，到达时间是当天 08:<minute>。 */
export function osEntryAt(key: string, minute: number): OsStripEntry {
  return {
    key,
    kind: COLLEAGUE_NOTIFY_EVENT.QUESTION_PENDING,
    source: "周报",
    text: "要不要发给老板？",
    at: stripMinute(minute),
    target: { kind: "thread", thread_id: STRIP_THREAD },
    stamp: key,
  };
}

export interface StripScene {
  notifications?: NotificationEntry[];
  /** 系统通知那一套转进来的提醒。 */
  os?: OsStripEntry[];
  /** 待接受列表里的单；都按「基线之后新到的」布置。 */
  intake?: IntakeItem[];
  /** 这个对话里的消息；缺省是一条用户消息，给空数组就是空白新对话。 */
  segments?: ChatSegment[];
}

/** 把用到的 store 清回初始，再按场景布置。 */
export function arrangeStrip(scene: StripScene = {}): void {
  resetReadOnOpenForTest();
  consumeMessagePanelFocus();
  TEAM_SHARE.resetEntriesForTest();
  useOsStripStore.setState({ entries: scene.os ?? [] });
  useColleagueStripStore.setState(useColleagueStripStore.getInitialState(), true);
  useIssuesPageRequestStore.setState({ request: null, seq: 0 });
  useIssuesStore.setState({ issues: [] });
  useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  useChatStore.setState({
    segmentsByThread: { [STRIP_THREAD]: scene.segments ?? [userSegment()] },
    subagentTabs: {},
  });
  const notifications = scene.notifications ?? [];
  useNotificationStore.setState({
    items: notifications,
    unreadCount: notifications.filter(isNotificationUnread).length,
    loaded: true,
  });
  if (scene.intake) {
    useColleagueStripStore.setState({ intakeBaseline: new Set<string>() });
    useIntakeStore.setState({ listing: intakeListing(scene.intake) });
  }
}

/** 「把这几条通知标为已读」这次命令调用应有的参数（拿来和 `invokeCmd.mock.calls` 比）。 */
export function markReadCall(ids: readonly string[]): unknown[] {
  return [CMD.NOTIFICATIONS_MARK, { ids, op: NOTIFICATION_OP_READ, scopeToken: SCOPE_TOKEN }];
}

/** 宿主对命令的回应：标已读返回标完之后的整份通知快照，其余命令没有返回值。 */
export function hostReply(cmd: string, args?: { ids?: readonly string[] }): Promise<unknown> {
  if (cmd !== CMD.NOTIFICATIONS_MARK) return Promise.resolve(undefined);
  const ids = args?.ids ?? [];
  const current = useNotificationStore.getState().items;
  const items = current.map((entry) =>
    ids.includes(entry.id) ? { ...entry, read_at: READ_AT } : entry,
  );
  return Promise.resolve({
    available: true,
    revision: SNAPSHOT_REVISION,
    unread_count: items.filter(isNotificationUnread).length,
    pending_action_count: 0,
    items,
  });
}
