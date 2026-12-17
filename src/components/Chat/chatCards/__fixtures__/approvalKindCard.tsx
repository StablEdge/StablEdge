import type { ReactElement } from "react";
import type { ApprovalTiming } from "../../../../features/chat/decision-card";
import { APPROVAL_KIND, resolveApprovalKind } from "../approvalDecisionKinds";
import type { ApprovalCardInput } from "../approvalInput";

/**
 * 测试用：按审批注册表取一张待确认的专用卡（MCP 工具 / 安装 / 定时），认不出或落到通用卡、
 * 载荷无效兜底卡时返回 null。专用卡都只给单次放行，通用卡才用的字段在这里补齐。
 * 生产里由 `ToolPermissionCard` 走同一张注册表分派。
 */
export function approvalKindCard(input: {
  approvalId: string;
  toolName?: string;
  kind: string | undefined;
  mcp: unknown;
  toolInput: Record<string, unknown>;
  timing: ApprovalTiming;
  onApprove: (approved: boolean, scope: "once") => void;
}): ReactElement | null {
  const full: ApprovalCardInput = {
    ...input,
    toolName: input.toolName ?? "",
    status: "pending",
    approvalMode: "standard",
    turnWideAllowed: false,
    onApprove: (approved) => input.onApprove(approved, "once"),
  };
  const entry = resolveApprovalKind(full);
  if (!entry.Card || entry.kind === APPROVAL_KIND.INSTALL_INVALID) return null;
  const { Card } = entry;
  return <Card key={full.approvalId} {...full} />;
}
