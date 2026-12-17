/**
 * 派任务状态的文案键（v13）：接收方把 Agent 的交付检查后交回前是「待检查」；交回后球在对方手上，
 * 接收方看到「待对方验收」，派出方仍看 UB 的「已交回，等验收」。只依赖常量文件，避免循环引用。
 */
import { COLLEAGUE_ROLE } from "./constants";
import { ASSIGNEE_KEY, COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

/** 状态列 / 标签里不直接对应 UB 状态的几档文案键（pages 命名空间）。 */
export const STATUS_LABEL_KEY = {
  /** 同事派给我、Agent 已交付、我还没交回。 */
  awaitingCheck: `${ASSIGNEE_KEY.statusPrefix}awaitingCheck`,
  /** 同事派给我、我已交回，在等对方验收（接收方视角）。 */
  awaitingPeer: `${ASSIGNEE_KEY.statusPrefix}awaitingPeer`,
  /**
   * Agent 已交付、在等我验收：不属于「待检查」「待对方验收」的都算（含派任务已不在途的），与归组
   * review 一致；越档待批不算，仍用宿主的「等我审」。
   */
  toReview: "issues.status.toReview",
} as const;

/** 本机在派任务里的角色。 */
export type ColleagueRole = (typeof COLLEAGUE_ROLE)[keyof typeof COLLEAGUE_ROLE];

/**
 * 派任务状态标签的文案键：接收方的「已交回」显示「待对方验收」；其余（含派出方）按显示状态取
 * `issues.colleague.status.*`。
 */
export function colleagueStatusLabelKey(shown: string, role: ColleagueRole): string {
  if (role === COLLEAGUE_ROLE.assignee && shown === COLLEAGUE_TASK_STATUS.submitted) {
    return STATUS_LABEL_KEY.awaitingPeer;
  }
  return `${ASSIGNEE_KEY.statusPrefix}${shown}`;
}
