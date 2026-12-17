/**
 * 系统通知点击后打开待办页的目标：某条任务，或「待接受」里新来的单。
 *
 * 用宿主通用的会话目标 `{kind:"conversation", id}`，id 写成 `issue:<任务 id>` 或
 * `issues-pending:<待接受的单 id>`。宿主把 id 当不透明字符串，只用来分组和原样回传；前缀只在前端
 * 解析，所以不用改宿主。会话目标不对应对话，宿主判断「要不要弹」时仍只看发起窗口在不在前台。
 * 这些前缀不放进 `messages/panel-focus/conversationId.ts`：那里的前缀还被用来判断「链接是不是
 * 同事消息」，加进去会让待办的目标被当成消息。
 */
import type { DesktopNotifyTarget } from "../../../platform/notification";
import { CONVERSATION_NOTIFY_TARGET_KIND } from "../../os-notify/osNotifyConstants";

export const ISSUE_NOTIFY_ID_PREFIX = "issue:";
/**
 * 「待接受」里来了新单。这时还没有任务，点击只打开待办页总览（待接受在最上面）。合并成多条时前缀后面
 * 不带 id（系统通知方案第 14 节）。
 */
export const ISSUE_PENDING_NOTIFY_ID_PREFIX = "issues-pending:";
/** 逐期 / 今天到期的每日汇总，点击打开待办页总览；前缀后面不带东西。 */
export const ISSUE_OVERDUE_NOTIFY_ID_PREFIX = "issues-overdue:";

export function issueNotifyTarget(issueId: string): DesktopNotifyTarget {
  return { kind: CONVERSATION_NOTIFY_TARGET_KIND, id: `${ISSUE_NOTIFY_ID_PREFIX}${issueId}` };
}

export function pendingNotifyTarget(intakeId: string): DesktopNotifyTarget {
  return {
    kind: CONVERSATION_NOTIFY_TARGET_KIND,
    id: `${ISSUE_PENDING_NOTIFY_ID_PREFIX}${intakeId}`,
  };
}

/** 合并后的「待接受」目标：只打开总览。 */
export function pendingOverviewTarget(): DesktopNotifyTarget {
  return { kind: CONVERSATION_NOTIFY_TARGET_KIND, id: ISSUE_PENDING_NOTIFY_ID_PREFIX };
}

export function overdueNotifyTarget(): DesktopNotifyTarget {
  return { kind: CONVERSATION_NOTIFY_TARGET_KIND, id: ISSUE_OVERDUE_NOTIFY_ID_PREFIX };
}

const ISSUE_NOTIFY_PREFIXES = [
  ISSUE_NOTIFY_ID_PREFIX,
  ISSUE_PENDING_NOTIFY_ID_PREFIX,
  ISSUE_OVERDUE_NOTIFY_ID_PREFIX,
];

/** 会话目标的 id 是不是待办这边的（同事转发的监听据此直接跳过，不当成认不出的 id）。 */
export function isIssueNotifyId(id: string): boolean {
  return ISSUE_NOTIFY_PREFIXES.some((prefix) => id.startsWith(prefix));
}

/** 会话目标的 id；不是会话目标返回 null。 */
function conversationIdOf(target: unknown): string | null {
  if (!target || typeof target !== "object") return null;
  const t = target as Record<string, unknown>;
  return t.kind === CONVERSATION_NOTIFY_TARGET_KIND && typeof t.id === "string" ? t.id : null;
}

/** 是「待接受」的目标（带不带单 id 都算）。 */
export function isPendingActivationTarget(target: unknown): boolean {
  return conversationIdOf(target)?.startsWith(ISSUE_PENDING_NOTIFY_ID_PREFIX) ?? false;
}

/** 是逐期汇总的目标。 */
export function overdueFromActivationTarget(target: unknown): boolean {
  return conversationIdOf(target)?.startsWith(ISSUE_OVERDUE_NOTIFY_ID_PREFIX) ?? false;
}

/** target 是会话目标且 id 带指定前缀时，返回前缀后面的部分；其它目标、后面是空的都返回 null。 */
function refAfterPrefix(target: unknown, prefix: string): string | null {
  if (!target || typeof target !== "object") return null;
  const t = target as Record<string, unknown>;
  if (t.kind !== CONVERSATION_NOTIFY_TARGET_KIND || typeof t.id !== "string") return null;
  if (!t.id.startsWith(prefix)) return null;
  return t.id.slice(prefix.length) || null;
}

/** `desktop_notification_activated` 的 target 是待办任务时返回任务 id（payload 按 unknown 读）。 */
export function issueIdFromActivationTarget(target: unknown): string | null {
  return refAfterPrefix(target, ISSUE_NOTIFY_ID_PREFIX);
}

/** `desktop_notification_activated` 的 target 是「待接受」里的新单时返回这条单的 id。 */
export function pendingIdFromActivationTarget(target: unknown): string | null {
  return refAfterPrefix(target, ISSUE_PENDING_NOTIFY_ID_PREFIX);
}
