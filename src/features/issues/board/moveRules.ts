/**
 * 看板「每一列能不能拖入」的唯一规则表（`MOVE_RULES`）。每条写明从哪列到哪列、对谁负责的任务、
 * 调哪个现有命令、什么条件下放行；判断逻辑在 `boardLogic.moveVerdict`，只从这里查，别处不再写一份。
 *
 * 宿主还没有对应命令的移动也登记在表里（`enabled: false` + `needsHostCommand`），拖过去显示
 * 「还不能这样移」而不是悄悄没反应；宿主补上命令后把这一条打开即可。
 *
 * 不在表里的（由 `moveVerdict` 先行拦下）：「要我处理」「待接入」两列的卡片拿不起来，
 * 也不能拖进这两列；同一列内不提示。
 */
import type { IssueRecord } from "../../../generated/commands";
import { receivedStartAction } from "../colleague/inProgress";
import { issueActions, selfStartAction } from "../issueLogic";
import { canComplete } from "../list/rowActions";
import type { BoardColumnKey } from "./constants";

/**
 * 一条移动做什么：`close` / `resume` 调现有命令；`selfStart` / `selfStop` 调本人「开始做 / 停下」
 *（`issue_self_start` / `issue_self_stop`，Q322）；`assign` 不调宿主命令，只打开派单（在卡片上选负责人，
 * 选好后走现有的 `issue_reassign`）；`stop` 是预留位，Agent / 同事负责的停下宿主还没有合适的命令；
 * `receivedStart` / `receivedStop` 是同事派给我的任务的「开始做 / 撤回开始」（`issue_colleague_task_action`，
 * 只改本机映射的开始时间）。
 */
export type BoardMoveCommand =
  | "close"
  | "resume"
  | "stop"
  | "assign"
  | "selfStart"
  | "selfStop"
  | "receivedStart"
  | "receivedStop";

/**
 * 规则只管哪类负责人的任务：`self` = 本人负责（自己的任务）；`received` = 同事派给我、现在由我本人
 * 负责；`others` = Agent / 同事负责（同事派给我、我又交给 Agent 的也算这一类）；不写 = 都管。三类互不重叠。
 */
export type MoveRuleOwner = "self" | "received" | "others";

export interface MoveRuleDef {
  from: BoardColumnKey;
  to: BoardColumnKey;
  /** 只对这类负责人的任务生效；同一 from→to 按负责人分行时，两行各写一个，互不重叠。 */
  owner?: MoveRuleOwner;
  command: BoardMoveCommand;
  /** false = 规则位留着但不放行（拖过去显示不可放，Alt+←/→ 也不动）。 */
  enabled: boolean;
  /** 不放行的原因是宿主缺命令（报告与文案里说明）。 */
  needsHostCommand?: boolean;
  /** 放行时这张卡片还要满足的条件。 */
  allows?: (issue: IssueRecord) => boolean;
  /** 放行时落点上的说明（`issues.board.drop.*`）。 */
  okKey: string;
  /** 条件不满足 / 规则未开放时的说明。 */
  blockedKey: string;
}

/**
 * 只放行安全的移动：
 * - 未开始 / 进行中 → 已完成：`issue_close(completed)`，只限本人负责、宿主允许关闭（同列表的「完成」）。
 * - 已完成 → 未开始：`issue_resume`，宿主允许恢复的才行（被停止的不行）。
 * - 进行中 → 未开始（停下）：本人点过「开始做」的本人任务放行，走 `issue_self_stop`（只清开始时间）。
 *   Agent / 同事负责的不放行：`issue_stop` 会把任务结束为「已取消」且以后不能再派，
 *   `issue_reassign` 不会停掉执行对话；要等宿主提供「停下执行对话、撤回授权、回到未开始、以后还能再派」的命令。
 * - 未开始 → 进行中（开始）：本人任务（没有执行会话）走 `issue_self_start`，不弹选人框。
 *   Agent / 同事负责的放行但不调宿主命令，只打开派单（`assign`）：在卡片上选负责人（默认高亮
 *   「新开对话」），选好后走 `issue_reassign`；卡片先留在未开始，等数据变了再移到进行中。
 *   取消则不调命令，顶部提示「没选负责人，任务仍在未开始」。
 * - 同事派给我、由我本人负责的：与本人任务同一手感（Q322 乙），拖到进行中直接「开始做」、拖回未开始
 *   即「撤回开始」，不弹选人框；走派任务那套命令（宿主不让它们走 `issue_self_start`）。已交回、
 *   等对方验收的不能拖回未开始。要交给 Agent 在详情右栏的「负责」里选。
 *   还在途的（已接受 / 被打回 / 已交回等验收）不能拖到已完成（Q-137）：`issue_close` 只关本机、
 *   对方不知道，落点提示去详情点「交回」；对方已取消、撤回的照常能拖到已完成。
 */
export const MOVE_RULES: readonly MoveRuleDef[] = [
  // 同事派给我、我本人负责的 → 已完成：在途的不放行（`canComplete` 已排除），提示走「交回」。
  // 排在通用的两行前面，`findMoveRule` 取第一条对得上的。
  {
    from: "todo",
    to: "done",
    owner: "received",
    command: "close",
    enabled: true,
    allows: canComplete,
    okKey: "drop.complete",
    blockedKey: "drop.handBack",
  },
  {
    from: "doing",
    to: "done",
    owner: "received",
    command: "close",
    enabled: true,
    allows: canComplete,
    okKey: "drop.complete",
    blockedKey: "drop.handBack",
  },
  {
    from: "todo",
    to: "done",
    command: "close",
    enabled: true,
    allows: canComplete,
    okKey: "drop.complete",
    blockedKey: "drop.notMine",
  },
  {
    from: "doing",
    to: "done",
    command: "close",
    enabled: true,
    allows: canComplete,
    okKey: "drop.complete",
    blockedKey: "drop.waitDelivery",
  },
  {
    from: "done",
    to: "todo",
    command: "resume",
    enabled: true,
    allows: (issue) => issueActions(issue).resume,
    okKey: "drop.resume",
    blockedKey: "drop.cannotResume",
  },
  // Q322 乙：本人任务 进行中 → 未开始，只对点过「开始做」、没有执行会话的放行（`issue_self_stop`）。
  {
    from: "doing",
    to: "todo",
    owner: "self",
    command: "selfStop",
    enabled: true,
    allows: (issue) => selfStartAction(issue) === "stop",
    okKey: "drop.selfStop",
    blockedKey: "drop.stopUnavailable",
  },
  // 同事派给我、我点过「开始做」的 进行中 → 未开始：撤回开始；已交回等验收的不放行。
  {
    from: "doing",
    to: "todo",
    owner: "received",
    command: "receivedStop",
    enabled: true,
    allows: (issue) => receivedStartAction(issue) === "stop",
    okKey: "drop.selfStop",
    blockedKey: "drop.stopUnavailable",
  },
  // Agent / 同事负责的 进行中 → 未开始：仍不放行（宿主缺命令）。
  {
    from: "doing",
    to: "todo",
    owner: "others",
    command: "stop",
    enabled: false,
    needsHostCommand: true,
    okKey: "drop.stop",
    blockedKey: "drop.stopUnavailable",
  },
  // Q322 乙：本人任务 未开始 → 进行中，没有执行会话的直接「开始做」（`issue_self_start`），不弹选人框。
  {
    from: "todo",
    to: "doing",
    owner: "self",
    command: "selfStart",
    enabled: true,
    allows: (issue) => selfStartAction(issue) === "start",
    okKey: "drop.selfStart",
    blockedKey: "drop.notAllowed",
  },
  // 同事派给我、由我本人负责的 未开始 → 进行中：直接「开始做」（派任务那套命令），不弹选人框。
  {
    from: "todo",
    to: "doing",
    owner: "received",
    command: "receivedStart",
    enabled: true,
    allows: (issue) => receivedStartAction(issue) === "start",
    okKey: "drop.selfStart",
    blockedKey: "drop.notAllowed",
  },
  // Agent / 同事负责的任务 未开始 → 进行中：弹选人框（`assign`），乙方案不动这一行。
  {
    from: "todo",
    to: "doing",
    owner: "others",
    command: "assign",
    enabled: true,
    okKey: "drop.start",
    blockedKey: "drop.notAllowed",
  },
];
