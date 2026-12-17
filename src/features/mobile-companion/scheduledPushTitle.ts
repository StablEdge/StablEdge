/**
 * 定时轮结束时的手机推送标题。
 *
 * 对话定时到点发起的一轮，桌面不发「已回复 / 等你确认 / 任务完成」，由定时收件箱发
 * 「定时任务已完成：<名称>」这一组通知；手机推送沿用同一组文案（`tasks` 的
 * `threadSchedule.notify.*.title`），不新增 key。
 *
 * 手机推送只看对话的段：是不是定时轮、有没有步骤被拦下，都用对话定时自己的判定；名称取定时轮
 * 用户段的展示正文（聊天流里的定时提示条也从这里取）。出错和被中止由调用方处理，不走这里。
 */
import type { ChatSegment, SegmentRole } from "../../entities/chat/types";
import { isTurnOfStream } from "../../entities/chat/userSteer";
import { tNs } from "../../i18n/t";
import { lastStreamRootTurnId } from "../desktop-notification/turnSummaryTitle";
import { RUN_STATUS, SCHEDULE_RULE_I18N_NS } from "../thread-schedule/constants";
import { isScheduledTaskTurn } from "../thread-schedule/inbox/scheduledTurn";
import { hardExceptionKinds } from "../thread-schedule/runOutcome";
import { parseScheduledTurnText } from "../thread-schedule/scheduledTurnText";

const USER_ROLE: SegmentRole = "user";

/** 发起这条流的用户段：流的第一段往前最近的那条用户段。 */
function triggeringUserSegment(
  segments: readonly ChatSegment[],
  rootTurnId: string,
): ChatSegment | undefined {
  const first = segments.findIndex((segment) => isTurnOfStream(segment.turnId, rootTurnId));
  for (let index = first - 1; index >= 0; index -= 1) {
    if (segments[index].role === USER_ROLE) return segments[index];
  }
  return undefined;
}

/**
 * 最后一轮是定时轮时返回推送标题，否则返回 null（按普通一轮处理）。
 * 有步骤被拦下时是「定时任务需要你处理」，其余是「定时任务已完成」，和定时收件箱的判定一致。
 */
export function scheduledPushTitle(segments: readonly ChatSegment[] | undefined): string | null {
  const all = segments ?? [];
  const root = lastStreamRootTurnId(all);
  if (!root || !isScheduledTaskTurn(all, root)) return null;
  const { title } = parseScheduledTurnText(triggeringUserSegment(all, root)?.content ?? "");
  const name = title || tNs(SCHEDULE_RULE_I18N_NS, "threadSchedule.notify.untitled");
  const blocked = hardExceptionKinds(all, root).length > 0;
  const status = blocked ? RUN_STATUS.NEEDS_ATTENTION : RUN_STATUS.SUCCEEDED;
  return tNs(SCHEDULE_RULE_I18N_NS, `threadSchedule.notify.${status}.title`, { name });
}
