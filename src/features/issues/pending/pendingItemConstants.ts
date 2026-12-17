/**
 * 「待接受」统一条目的取值。待办页的合并列表和 Agent 的 `issue list_inbox`（宿主侧）共用这一组值，
 * 两边对照同一份金样 `src-tauri/tests/fixtures/issue_pending_item_cases.json`。
 */
import type { IntakeSource, IntakeState } from "../../../generated/commands";

/** 一条待接受的来源；条目上要标明，界面按它显示来源文字。 */
export const PENDING_SOURCE = {
  /** 同事派来的任务（收件箱里的派任务，还没接受）。 */
  colleagueTask: "colleague_task",
  /** 同事在回复里请我的 Agent 做事（待接入，带请求 id）。 */
  colleagueRequest: "colleague_request",
  /** 收到的转发点了「加入待办」（待接入，不带请求 id）。 */
  colleagueShare: "colleague_share",
  /** 其他外部来源的待接入（GitHub、飞书、团队指派、飞书项目）。 */
  external: "external",
  /** Agent 提议新建的待办。 */
  agentProposal: "agent_proposal",
  /** 我派给同事、被拒绝后回到我手上的。 */
  declinedBack: "declined_back",
} as const;
export type PendingSource = (typeof PENDING_SOURCE)[keyof typeof PENDING_SOURCE];

export const PENDING_STATE = {
  /** 等本人点「接受」或「拒绝」。 */
  pending: "pending",
  /** 命中待接入自动接收规则、宿主已建成任务：只展示，不用再点。 */
  autoAccepted: "auto_accepted",
} as const;
export type PendingState = (typeof PENDING_STATE)[keyof typeof PENDING_STATE];

/** 排序时的先后：等我处理的排在已自动接收的前面。 */
export const PENDING_STATE_RANK: Readonly<Record<PendingState, number>> = {
  [PENDING_STATE.pending]: 0,
  [PENDING_STATE.autoAccepted]: 1,
};

export const PENDING_FROM_KIND = {
  colleague: "colleague",
  external: "external",
  agent: "agent",
} as const;
export type PendingFromKind = (typeof PENDING_FROM_KIND)[keyof typeof PENDING_FROM_KIND];

/** 自动接收的原因；现在只有待接入规则这一种（同事派来的任务没有自动接收）。 */
export const PENDING_AUTO_REASON = { intakeRule: "intake_rule" } as const;
export type PendingAutoReason = (typeof PENDING_AUTO_REASON)[keyof typeof PENDING_AUTO_REASON];

/** 条目 key：`<来源>:<原始 id>`。 */
export const PENDING_KEY_SEPARATOR = ":";

const DAY_MS = 24 * 60 * 60 * 1000;
/** 自动接收的条目留几天（界面上的说明也用这个数）。 */
export const AUTO_ACCEPTED_KEEP_DAYS = 7;
/** 自动接收的条目只留最近这么久，更早的去任务列表里看。 */
export const AUTO_ACCEPTED_WINDOW_MS = AUTO_ACCEPTED_KEEP_DAYS * DAY_MS;

export const INTAKE_STATE_PENDING: IntakeState = "pending";
export const INTAKE_STATE_ACCEPTED: IntakeState = "accepted";
/** 宿主 `issues/intake/constants.rs` 的 `DECIDED_BY_AUTO`。 */
export const INTAKE_DECIDED_BY_AUTO = "auto";
export const AGENT_INTAKE_SOURCE: IntakeSource = "agent";
