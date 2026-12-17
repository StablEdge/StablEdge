/**
 * 「要我处理」的件数：待接入（宿主 `pendingCount`）+ 宿主收件箱计数（`needs_me` 四类：没送到 /
 * 等你回答 / 等你批准与待你验收 / 卡住）。三处共用这一个数（用户 11-16 定，以侧栏为准）：侧栏「待办任务」角标、
 * 标题栏「消息」按钮悬停提示里的「待办 N 件」、消息中心「待办」页签的圆点件数（后两处经
 * messages/message-center 的 `useEntryMarks`）。逾期提醒不在这个数里，那两处另外亮点。
 * 角标的 `99+` 封顶由 `UnreadBadge`（`UNREAD_BADGE_MAX`）负责。
 *
 * Q175 ②：再加上问题表里跨对话的待答问题，减掉被问题行替代的等回答任务（它们已在收件箱计数里），
 * 见 `pendingQuestionExtra`。sidecar 的 ask_user 内存计数不计入。
 *
 * Q332：待接入只数不折叠的（`notifyPendingCount`），折叠的外部单不进角标。
 *
 * Q-135：再加上同事派来、还没接受的任务（`usePendingOffers`，已去掉由待接入代表的）；接受或拒绝后
 * 从这里减掉，接受后的任务按它自己的状态进收件箱计数（Q-139）。
 *
 * Q-161：同事派来、我已交回的任务（交回即认可）不算「要我处理」。宿主收件箱计数已经不含这一类
 * （`issue_inbox` 的 needs_me 口径，宿主 2a3668ff8），这里直接用 `inboxCount`，不再自己扣减。
 *
 * 用户 11-16：我派给同事、被拒绝后回到我手上的任务也算「要我处理」。宿主收件箱计数已经含这一类
 * （`issues::service::declined_back`，与前端 `isDeclinedBack` 共用金样），系统提醒、托盘也是这个数，
 * 这里不再另加。
 */
import { useMemo } from "react";
import { usePendingOffers } from "../colleague/pendingOffersStore";
import { useIntakeStore } from "../intake/intakeStore";
import { notifyPendingCount } from "../intake/notifyQuiet";
import { useIssuesStore } from "../issuesStore";
import { pendingQuestionExtra } from "../questions/pendingQuestionRows";
import { usePendingQuestionsStore } from "../questions/pendingQuestionsStore";

export function todoCount(
  intakePending: number,
  inboxCount: number,
  questionExtra = 0,
  offers = 0,
): number {
  return (
    Math.max(0, intakePending) +
    Math.max(0, inboxCount) +
    Math.max(0, questionExtra) +
    Math.max(0, offers)
  );
}

export function useTodoCount(): number {
  const intakePending = useIntakeStore((state) => notifyPendingCount(state.listing));
  const inboxCount = useIssuesStore((state) => state.inboxCount);
  const issues = useIssuesStore((state) => state.issues);
  const questions = usePendingQuestionsStore((state) => state.items);
  const extra = useMemo(() => pendingQuestionExtra(questions, issues), [questions, issues]);
  const offers = usePendingOffers();
  return todoCount(intakePending, inboxCount, extra, offers.length);
}
