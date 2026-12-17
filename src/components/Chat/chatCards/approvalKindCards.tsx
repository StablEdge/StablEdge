import { McpApprovalCard, mcpApprovalOf } from "../../../features/abilities/mcp/chat";
import {
  InstallApprovalCard,
  InstallApprovedDetail,
  InstallPayloadInvalidCard,
  installApprovalOf,
} from "../../../features/abilities/install-approval";
import {
  SCHEDULE_APPROVAL_SCOPE,
  ScheduleConfirmCard,
  scheduleApprovalOf,
} from "../../../features/thread-schedule";
import { KnowledgeApprovalDiff, parseKnowledgeApproval } from "../../../features/knowledge-tool";
import { RuleProposalApprovalCard } from "./RuleProposalApprovalCard";
import { MemoryApprovalDetails } from "./MemoryApprovalDetails";
import { parseMemoryApproval } from "./memoryApprovalPayload";
import { ConversationCreateDetails } from "./ConversationCreateDetails";
import { conversationOf, ruleProposalOf, type ApprovalCardInput } from "./approvalInput";

/**
 * 审批注册表里各卡种的组件：专用卡（整卡，入参就是 `ApprovalCardInput`）和通用卡的正文
 * （`{ input }`）。都只做「从入参解析载荷 → 交给原来的卡片 / 正文组件」，不改卡片本身。
 */

export function McpKindCard(input: ApprovalCardInput) {
  const payload = mcpApprovalOf(input.kind, input.mcp);
  if (!payload) return null;
  const { approvalId, toolInput, timing, onApprove } = input;
  return <McpApprovalCard {...{ approvalId, toolInput, timing, onApprove }} payload={payload} />;
}

export function InstallKindCard({ kind, toolInput, timing, onApprove }: ApprovalCardInput) {
  const payload = installApprovalOf(kind, toolInput);
  if (!payload) return null;
  return <InstallApprovalCard payload={payload} timing={timing} onApprove={onApprove} />;
}

/** Q359：kind 是安装审批卡、载荷却解析失败时不退回通用卡，给只能拒绝、完整展示原文的兜底卡。 */
export function InstallInvalidKindCard({ toolInput, timing, onApprove }: ApprovalCardInput) {
  return <InstallPayloadInvalidCard toolInput={toolInput} timing={timing} onApprove={onApprove} />;
}

/** 登记定时项只放行一次（不进「本会话全部允许」）。 */
export function ScheduleKindCard({
  approvalId,
  kind,
  toolName,
  toolInput,
  timing,
  onApprove,
}: ApprovalCardInput) {
  const card = scheduleApprovalOf(kind, toolName, toolInput);
  if (!card) return null;
  return (
    <ScheduleConfirmCard
      card={card}
      approvalId={approvalId}
      timing={timing}
      onDecide={(approved) => onApprove(approved, SCHEDULE_APPROVAL_SCOPE)}
    />
  );
}

export function RuleProposalBody({ input }: { input: ApprovalCardInput }) {
  const payload = ruleProposalOf(input);
  return payload ? <RuleProposalApprovalCard payload={payload} /> : null;
}

export function MemoryBody({ input }: { input: ApprovalCardInput }) {
  const payload = parseMemoryApproval(input.toolName, input.toolInput);
  return payload ? <MemoryApprovalDetails payload={payload} groupSize={input.groupSize} /> : null;
}

export function KnowledgeBody({ input }: { input: ApprovalCardInput }) {
  const payload = parseKnowledgeApproval(input.toolName, input.toolInput);
  return payload ? <KnowledgeApprovalDiff payload={payload} /> : null;
}

export function ConversationCreateBody({ input }: { input: ApprovalCardInput }) {
  const payload = conversationOf(input);
  return payload ? <ConversationCreateDetails payload={payload} /> : null;
}

/** 安装卡结束后结局行展开看的条目（安装 MCP 已批准另有下一步，见 `ApprovalOutcome`）。 */
export function InstallDetail({ input }: { input: ApprovalCardInput }) {
  const payload = installApprovalOf(input.kind, input.toolInput);
  return payload ? <InstallApprovedDetail payload={payload} /> : null;
}
