/**
 * 0.4.6 P8 外部任务来源的宿主命令封装（H1–H6 + P11 审计计数）。
 *
 * 这几条命令不进 `CommandContracts`，这里用 `invokeCommand<生成类型>(CMD.X)`；
 * 命令名常量仍登记在 `commands.ts` 的 `CMD`。写命令带账号作用域令牌，
 * 只读命令不带（契约见 `docs/mode/0.4.7-外部任务来源界面说明.md` §3.1）。调用方直接从本文件引入。
 */
import type {
  ExtItemDetail,
  ExtSourceStatus,
  IntakeItem,
  IntakeSource,
  IssueExtAuditPendingCount,
  IssueExtDecideResult,
} from "../generated/commands";
import { requireAccountScopeToken } from "./accountScope";
import { CMD } from "./commands";
import { invokeCommand } from "./invoke";

/** `issue_ext_decide` 的决定方向。 */
export const EXT_DECISION = { APPROVE: "approve", REJECT: "reject" } as const;
export type ExtDecision = (typeof EXT_DECISION)[keyof typeof EXT_DECISION];

/** `issue_ext_decide` 的入口：待办详情按钮或对话确认卡。 */
export const EXT_DECIDE_VIA = { DETAIL_BUTTON: "detail_button", AGENT_CARD: "agent_card" } as const;
export type ExtDecideVia = (typeof EXT_DECIDE_VIA)[keyof typeof EXT_DECIDE_VIA];

/** 外部条目的定位：待接受里的 intake 或已接受的待办，两者至少给一个。 */
export interface ExtItemRef {
  intakeId?: string | null;
  issueId?: string | null;
}

export interface ExtDecideInput extends ExtItemRef {
  decision: ExtDecision;
  reason?: string | null;
  via: ExtDecideVia;
}

const scope = () => requireAccountScopeToken();

export const issueExtApi = {
  /** H1：各外部来源的开关与同步状况（只读）。 */
  sourcesStatus: () => invokeCommand<ExtSourceStatus[]>(CMD.ISSUE_EXT_SOURCES_STATUS),
  /** H2：开关来源；返回这一行的最新状态。 */
  setSourceEnabled: (source: IntakeSource, enabled: boolean) =>
    invokeCommand<ExtSourceStatus>(CMD.ISSUE_EXT_SOURCE_SET_ENABLED, {
      source,
      enabled,
      scopeToken: scope(),
    }),
  /** H3：立即刷新（同时解除登录失效暂停）。 */
  refreshSource: (source: IntakeSource) =>
    invokeCommand<null>(CMD.ISSUE_EXT_SOURCE_REFRESH, { source, scopeToken: scope() }),
  /** H4：本人拒绝或宿主收起的近 7 天条目。 */
  voidedList: () => invokeCommand<IntakeItem[]>(CMD.ISSUE_INTAKE_VOIDED_LIST),
  /** H5：外部审批详情。 */
  itemGet: ({ intakeId, issueId }: ExtItemRef) =>
    invokeCommand<ExtItemDetail>(CMD.ISSUE_EXT_ITEM_GET, {
      intakeId: intakeId ?? null,
      issueId: issueId ?? null,
    }),
  /** 同意 / 拒绝；失败走 `CommandError`，`details.key` 是决定行 id。 */
  decide: ({ intakeId, issueId, decision, reason, via }: ExtDecideInput) =>
    invokeCommand<IssueExtDecideResult>(CMD.ISSUE_EXT_DECIDE, {
      intakeId: intakeId ?? null,
      issueId: issueId ?? null,
      decision,
      reason: reason ?? null,
      via,
      scopeToken: scope(),
    }),
  /** P11：本机还没上传的外部操作审计记录（字段为 snake_case）。 */
  auditPendingCount: () =>
    invokeCommand<IssueExtAuditPendingCount>(CMD.ISSUE_EXT_AUDIT_PENDING_COUNT),
  /** H6：结束宿主侧的登录等待（关不了用户自己的终端窗口）。 */
  cancelCatalogLogin: (catalogId: string) =>
    invokeCommand<null>(CMD.CLI_CATALOG_LOGIN_CANCEL, { catalogId, scopeToken: scope() }),
};
