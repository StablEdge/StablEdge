/**
 * issues 域（本机任务）命令的 args / result 契约。
 *
 * 与 `cicdCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends
 * IssueCommandContracts` 合并；命令名常量集中登记在 `commands.ts` 的 `CMD` 字典。
 * 写命令都带账号作用域令牌；投递三条命令由宿主按调用窗口判定归属。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type {
  CommandSignatures as G,
  IssueRecord as IssueRecordG,
  ReviewerKind,
  Tier,
} from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

/**
 * Q175-D6 三条新命令的手写契约：本分支不重新生成 `src/generated`，形状照抄宿主
 * `issues/colleague/model.rs`（camelCase）与 F8 `collab/share/task_views.rs`（snake_case）。
 * 主会话跑 codegen 后可换成 `P<"issueReassign">` 等。
 */
export interface IssueReassignArgsInput {
  kind: "self" | "agent" | "colleague";
  assigneeThreadId?: string | null;
  workspaceUuid?: string | null;
  reviewerKind?: ReviewerKind | null;
  reviewerThreadId?: string | null;
  maxTier?: Tier | null;
  colleagueUserUuid?: string | null;
  colleagueDisplay?: string | null;
  /** 前端 `dueWire.ts` 换好的 ISO 8601，宿主透传给 UB。 */
  dueWire?: string | null;
  note?: string | null;
  /** `agent`：交给 Agent 时顺手放开外部任务的执行封顶（Q315 后续）。缺省不放开；非外部任务传 true 宿主拒绝。 */
  allowExec?: boolean;
  /** `agent` 且宿主新开对话时新对话记住的模型；不传沿用窗口默认模型，接已有对话时传了宿主会拒。 */
  modelKey?: string | null;
}

export type IssueColleagueTaskActionName =
  | "accept"
  | "decline"
  | "submit"
  | "approve"
  | "return"
  | "cancel"
  | "nudge"
  /** 只走本机：UB 已接受、本机缺映射时补建待办，不发 UB。 */
  | "repair"
  /** 只读本机：返回映射到的任务（`issue`，没有映射为 null），不连 UB、不写库。 */
  | "lookup"
  /** 只写本机（Q272③a）：接收方「开始做」/「撤回开始」，只改 `started_at`，不连 UB。 */
  | "start"
  | "unstart"
  /** 派出方收回（Q274）：UB 取消，再把本机负责人改回自己、删映射。 */
  | "recall";

export interface IssueColleagueTaskActionArgsInput {
  shareUuid: string;
  action: IssueColleagueTaskActionName;
  text?: string | null;
  suggestUserUuid?: string | null;
}

/** F8 `ShareTaskState`（宽松反序列化，字段名与 UB 一致）。 */
export interface ShareTaskStateLocal {
  request_id: string;
  status: string;
  status_at: string | null;
  status_by_user_uuid: string | null;
  reason: string | null;
  reason_code: string | null;
  suggest_user_uuid: string | null;
  submitted_summary: string | null;
  last_nudged_at: string | null;
}

export interface IssueColleagueActionResultLocal {
  issue: IssueRecordG | null;
  task: ShareTaskStateLocal | null;
  /**
   * 宿主 `stabledge_delete::MappedState`，只有 `lookup` 带（Q242×Q261），旧宿主不带。
   * codegen 前按 unknown 读，由 `useLocalTaskMapping` 的类型守卫缩窄。
   */
  mapping?: unknown;
}

export interface IssueCommandContracts {
  // ---- 只读 ----
  /** 档位选项、默认档位与字数上限。 */
  issue_policy_get: { result: R<"issuePolicyGet"> };
  issue_list: { args: { openOnly: P<"issueList">[0] }; result: R<"issueList"> };
  /** 「需要我处理」的任务与计数。 */
  issue_inbox: { result: R<"issueInbox"> };
  issue_get: { args: { id: P<"issueGet">[0] }; result: R<"issueGet"> };
  /** 派出记录，新的在前；`issueId` 为 null 看全部。只读本机，不连 UB。 */
  issue_dispatch_records: {
    args: { issueId: P<"issueDispatchRecords">[0] };
    result: R<"issueDispatchRecords">;
  };
  /** 任务发起人显示名（接入记录里的），给列表搜索用。只读本机，不连 UB。 */
  issue_actor_names: { result: R<"issueActorNames"> };

  // ---- 本人写操作 ----
  issue_create: {
    args: { input: P<"issueCreate">[0]; scopeToken: P<"issueCreate">[1] };
    result: R<"issueCreate">;
  };
  issue_reply: {
    args: { id: P<"issueReply">[0]; text: P<"issueReply">[1]; scopeToken: P<"issueReply">[2] };
    result: R<"issueReply">;
  };
  issue_review: {
    args: {
      id: P<"issueReview">[0];
      accept: P<"issueReview">[1];
      reason: P<"issueReview">[2];
      scopeToken: P<"issueReview">[3];
    };
    result: R<"issueReview">;
  };
  issue_escalation_decide: {
    args: {
      id: P<"issueEscalationDecide">[0];
      approve: P<"issueEscalationDecide">[1];
      scopeToken: P<"issueEscalationDecide">[2];
    };
    result: R<"issueEscalationDecide">;
  };
  issue_stop: {
    args: { id: P<"issueStop">[0]; reason: P<"issueStop">[1]; scopeToken: P<"issueStop">[2] };
    result: R<"issueStop">;
  };
  issue_close: {
    args: {
      id: P<"issueClose">[0];
      outcome: P<"issueClose">[1];
      reason: P<"issueClose">[2];
      scopeToken: P<"issueClose">[3];
    };
    result: R<"issueClose">;
  };
  issue_resume: {
    args: { id: P<"issueResume">[0]; note: P<"issueResume">[1]; scopeToken: P<"issueResume">[2] };
    result: R<"issueResume">;
  };
  issue_delivery_retry: {
    args: { id: P<"issueDeliveryRetry">[0]; scopeToken: P<"issueDeliveryRetry">[1] };
    result: R<"issueDeliveryRetry">;
  };
  /** Q322：本人负责、没有执行会话的任务「开始做 / 停下」，都幂等。 */
  issue_self_start: {
    args: { id: P<"issueSelfStart">[0]; scopeToken: P<"issueSelfStart">[1] };
    result: R<"issueSelfStart">;
  };
  issue_self_stop: {
    args: { id: P<"issueSelfStop">[0]; scopeToken: P<"issueSelfStop">[1] };
    result: R<"issueSelfStop">;
  };

  // ---- 待办上云 Q261 本机删除 / 恢复（手写契约；codegen 后可换成 P<"issueDelete">） ----
  issue_delete: {
    args: { id: string; scopeToken: P<"issueResume">[2] };
    result: IssueRecordG;
  };
  issue_restore: {
    args: { id: string; scopeToken: P<"issueResume">[2] };
    result: IssueRecordG;
  };
  issue_set_private: {
    args: { id: string; isPrivate: boolean; scopeToken: P<"issueResume">[2] };
    result: IssueRecordG;
  };

  // ---- Q175-D6 改负责人与派任务（手写契约，见文件头） ----
  issue_reassign: {
    args: { id: string; input: IssueReassignArgsInput; scopeToken: P<"issueResume">[2] };
    result: IssueRecordG;
  };
  issue_colleague_task_action: {
    args: { input: IssueColleagueTaskActionArgsInput; scopeToken: P<"issueResume">[2] };
    result: IssueColleagueActionResultLocal;
  };
  issue_colleague_task_sync: {
    args: { shareUuid: string | null; scopeToken: P<"issueResume">[2] };
    result: IssueRecordG[];
  };

  // ---- 投递：认领 → 以普通用户消息发出 → 结算 ----
  issue_delivery_claim: {
    args: { threadId: P<"issueDeliveryClaim">[0] };
    result: R<"issueDeliveryClaim">;
  };
  issue_delivery_settle: {
    args: { claimId: P<"issueDeliverySettle">[0]; delivered: P<"issueDeliverySettle">[1] };
    result: R<"issueDeliverySettle">;
  };
  issue_delivery_pending: { result: R<"issueDeliveryPending"> };
}
