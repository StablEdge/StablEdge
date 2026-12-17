/**
 * 判断某条流（以 `assistantTurnId` 为根的 assistant 回合）是不是定时到点发出的系统轮：
 * 找到这条流的第一段，往前最近的那条用户段带 `systemOrigin = scheduled_task` 即是。
 *
 * 用途：`streamEnd` 据此跳过通用「任务完成」通知——定时轮的结束通知只由收件箱在运行记录
 * 进入终态时发一次（`scheduleNotifications`）。
 */
import type { ChatSegment, SegmentRole } from "../../../entities/chat/types";
import { isTurnOfStream } from "../../../entities/chat/userSteer";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../../chat/system-turn/constants";

const USER_ROLE: SegmentRole = "user";

export function isScheduledTaskTurn(
  segments: readonly ChatSegment[],
  assistantTurnId: string | null | undefined,
): boolean {
  const first = segments.findIndex((segment) => isTurnOfStream(segment.turnId, assistantTurnId));
  if (first < 0) return false;
  for (let index = first - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment.role !== USER_ROLE) continue;
    return segment.metadata?.systemOrigin === SYSTEM_ORIGIN_SCHEDULED_TASK;
  }
  return false;
}
