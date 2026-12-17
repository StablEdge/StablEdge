/**
 * 「我派出的任务被接受、交回、拒绝」的通知判定（纯函数，同事三线接口 §8）。
 *
 * 来源是 UB 通知 `share.task_status`：接收人每做一步，UB 给派发人发一条新通知（每次状态变化一条，
 * 不原地更新），铃铛里照常是一条普通通知行。这里只认其中三种状态，对应三类事件；催办
 * （`event: "nudge"`，发给接收人）、派发人自己的动作产生的状态（验收通过、打回、收回，发给接收人）、
 * 被撤回或过期清空的都不算。
 *
 * 第一次快照（基线）不弹，避免启动时把历史未读全部弹一遍；已弹出的通知被读过、撤回或从快照里消失时收回。
 */
import {
  COLLEAGUE_NOTIFY_EVENT,
  colleagueNotifyRule,
  type ColleagueNotifyEvent,
} from "../../collab/colleague-notify/notifyRules";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { isNotificationUnread } from "../../notifications/unreadRules";
import { COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

/** UB 派任务状态通知的 kind（宿主 `NOTIFICATION_KIND_TASK_STATUS`）。 */
export const TASK_STATUS_NOTIFICATION_KIND = "share.task_status";
/** payload.event 的催办取值（宿主 `TASK_EVENT_NUDGE`）；缺省或其它值都是状态变化。 */
export const TASK_STATUS_NUDGE_EVENT = "nudge";

/** 接收人的三个动作落成的状态 → 派发人这边的事件。 */
const EVENT_BY_STATUS: Readonly<Partial<Record<string, ColleagueNotifyEvent>>> = {
  [COLLEAGUE_TASK_STATUS.accepted]: COLLEAGUE_NOTIFY_EVENT.SENT_TASK_ACCEPTED,
  [COLLEAGUE_TASK_STATUS.submitted]: COLLEAGUE_NOTIFY_EVENT.SENT_TASK_SUBMITTED,
  [COLLEAGUE_TASK_STATUS.declined]: COLLEAGUE_NOTIFY_EVENT.SENT_TASK_DECLINED,
};

export interface SentTaskNotice {
  /** 通知 id。 */
  id: string;
  revision: number;
  event: ColleagueNotifyEvent;
  shareUuid: string;
  /** 对方填的原因（拒绝时有）；同事写的内容，只当纯文本。 */
  reason: string | null;
  /** UB 下发的标题和正文，本机找不到这条任务时用。 */
  title: string;
  body: string;
  unread: boolean;
}

export interface SentTaskToastPlan {
  send: SentTaskNotice[];
  /** 要收回的通知 id。 */
  retract: string[];
}

type Loose = Record<string, unknown>;

function asRecord(value: unknown): Loose | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Loose) : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 不是这三种状态变化的通知（含催办、被撤回、过期清空、缺字段）返回 null。 */
export function sentTaskNoticeOf(raw: unknown): SentTaskNotice | null {
  const n = asRecord(raw);
  if (!n || n.kind !== TASK_STATUS_NOTIFICATION_KIND || typeof n.id !== "string") return null;
  const payload = asRecord(n.payload);
  if (!payload || payload.event === TASK_STATUS_NUDGE_EVENT) return null;
  if (payload.revoked === true || payload.content_purged === true) return null;
  const event = EVENT_BY_STATUS[text(payload.status)];
  const shareUuid = text(payload.share_uuid) || TEAM_SHARE.uuidFromNotification(n);
  if (!event || !shareUuid) return null;
  return {
    id: n.id,
    revision: typeof n.revision === "number" ? n.revision : 0,
    event,
    shareUuid,
    reason: text(payload.reason) || null,
    title: text(n.title),
    body: text(n.body),
    unread: isNotificationUnread(n),
  };
}

/**
 * @param seen 上一次快照里的全部通知 id；为 null 表示这是基线（重置后的第一次），只记录不弹。
 * @param shown 已经弹出且尚未收回的通知 id。
 */
export function planSentTaskToasts(
  seen: ReadonlySet<string> | null,
  next: readonly unknown[],
  shown: ReadonlySet<string>,
): SentTaskToastPlan {
  const plan: SentTaskToastPlan = { send: [], retract: [] };
  const live = new Set<string>();
  for (const item of next) {
    const notice = sentTaskNoticeOf(item);
    if (!notice || !notice.unread) continue;
    live.add(notice.id);
    if (seen && !seen.has(notice.id) && colleagueNotifyRule(notice.event).toast) {
      plan.send.push(notice);
    }
  }
  for (const id of shown) {
    if (!live.has(id)) plan.retract.push(id);
  }
  return plan;
}
