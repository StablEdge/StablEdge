/**
 * 「处理外部审批」确认卡（S18–S20）的纯函数：作答 → 8 种结局、回给 Agent 的回执、文案键。
 * 确认标记沿用「处理同事任务」卡（`task_action_done / failed / cancelled`）：
 * - done 的回执写 `decide_external decision=<approve|reject> state=<succeeded|already_handled>`；
 * - failed 的回执照旧是 `CODE: 说明`，冲突 / 结果未确认按错误码单独成一种结局。
 */
import {
  EXT_CARD_DECISION,
  TASK_ACTION_DECIDE_EXTERNAL,
  type ExtCardDecision,
  type ExtDecideSpec,
} from "../../../entities/chat/extDecideConfirmKind";
import { EXT_DECISION_STATE, EXT_ERROR } from "../../../entities/issues/extSource";
import type { StatusTagTone } from "../../../shared/ui/StatusTag";
import type { DecisionStatus } from "../../chat/decision-card";
import type { IssuesPageRequest } from "../issuesPageRequestStore";
import { failedCodeOf, receiptOf, TASK_ACTION_I18N, taskActionStatus } from "./taskActionCardModel";

export type ExtCardOutcome =
  | "waiting"
  | "approved"
  | "rejected"
  | "already_handled"
  | "failed"
  | "conflict"
  | "unconfirmed"
  | "cancelled"
  | "expired";

const ALREADY_HANDLED_MARK = `state=${EXT_DECISION_STATE.ALREADY_HANDLED}`;

export function extCardOutcome(
  answer: string | undefined,
  expired: boolean,
  decision: ExtCardDecision,
): ExtCardOutcome {
  const status = taskActionStatus(answer, expired);
  if (status === "approved") {
    if (receiptOf(answer).includes(ALREADY_HANDLED_MARK)) return "already_handled";
    return decision === EXT_CARD_DECISION.REJECT ? "rejected" : "approved";
  }
  if (status === "failed") {
    const code = failedCodeOf(answer);
    if (code === EXT_ERROR.DECISION_CONFLICT) return "conflict";
    if (code === EXT_ERROR.WRITE_UNCONFIRMED) return "unconfirmed";
    return "failed";
  }
  if (status === "cancelled" || status === "expired" || status === "waiting") return status;
  return "cancelled";
}

export interface ExtOutcomeMeta {
  /** 结局行的图标与默认状态词（取 `DECISION_STATUS_META`）。 */
  status: DecisionStatus;
  /** 状态表里没有的细分结局：chat 命名空间的状态词与色调。 */
  labelKey?: string;
  tone?: StatusTagTone;
}

const O = `${TASK_ACTION_I18N}.outcome.ext`;

export const EXT_OUTCOME_META: Readonly<Record<ExtCardOutcome, ExtOutcomeMeta>> = {
  waiting: { status: "waiting" },
  approved: { status: "approved", labelKey: `${O}.approved` },
  rejected: { status: "approved", labelKey: `${O}.rejected` },
  already_handled: { status: "cancelled", labelKey: `${O}.already_handled`, tone: "off" },
  failed: { status: "failed", labelKey: `${O}.failed` },
  conflict: { status: "failed", labelKey: `${O}.conflict`, tone: "off" },
  unconfirmed: { status: "failed", labelKey: `${O}.unconfirmed`, tone: "wait" },
  cancelled: { status: "cancelled" },
  expired: { status: "expired" },
};

/** 卡头标题 / 确认按钮的文案键：按方向取。 */
export function extCardKey(part: "title" | "confirm", decision: ExtCardDecision): string {
  return `${TASK_ACTION_I18N}.${part}.${TASK_ACTION_DECIDE_EXTERNAL}.${decision}`;
}

/** 确认成功后回给 Agent 的回执（语言无关）。 */
export function extDoneReceipt(decision: ExtCardDecision, state: string): string {
  return `${TASK_ACTION_DECIDE_EXTERNAL} decision=${decision} state=${state}`;
}

/** 「打开待办详情」「去待办详情处理」的落点。 */
export function extPageRequestOf(spec: ExtDecideSpec): IssuesPageRequest {
  if (spec.intakeId) return { intakeId: spec.intakeId };
  return spec.issueId ? { issueId: spec.issueId } : {};
}
