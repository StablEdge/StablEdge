/**
 * `approval_get` / `approval_decide`（消息中心审批就地处理，0.4.5 F10）的过渡封装。
 *
 * 宿主命令在 `src-tauri/src/sync/approval/commands.rs`，但 `src/generated/commands.ts` 要等维护者跑
 * `codegen:commands` 才有类型。在那之前结果按 `unknown` 收下、用守卫缩窄；codegen 之后改成
 * `invokeCmd(CMD.APPROVAL_DECIDE, …)` 并删掉这里的手写接口。
 */
import { requireAccountScopeToken } from "./accountScope";
import { CMD } from "./commands";
import { invokeCommand } from "./invoke";

/** 与 Rust `ApprovalDecideResult` 一致（snapshot 只按需读取，不在这里校验形状）。 */
export interface ApprovalDecideResultView {
  businessStatus: string | null;
  business: Record<string, unknown> | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function toDecideResult(raw: unknown): ApprovalDecideResultView {
  const record = asRecord(raw);
  const status = record?.business_status;
  return {
    businessStatus: typeof status === "string" && status ? status : null,
    business: asRecord(record?.business),
  };
}

export interface ApprovalDecideInput {
  notificationId: string;
  decision: string;
  reason: string | null;
  idempotencyKey: string;
}

export async function decideApproval(
  input: ApprovalDecideInput,
): Promise<ApprovalDecideResultView> {
  const raw = await invokeCommand<unknown>(CMD.APPROVAL_DECIDE, {
    notificationId: input.notificationId,
    decision: input.decision,
    reason: input.reason,
    idempotencyKey: input.idempotencyKey,
    scopeToken: requireAccountScopeToken(),
  });
  return toDecideResult(raw);
}

/** 审批详情（UB `serialize_approval` 原样）；前端宽松读取。 */
export async function getApproval(approvalUuid: string): Promise<Record<string, unknown> | null> {
  const raw = await invokeCommand<unknown>(CMD.APPROVAL_GET, {
    approvalUuid,
    scopeToken: requireAccountScopeToken(),
  });
  return asRecord(raw);
}
