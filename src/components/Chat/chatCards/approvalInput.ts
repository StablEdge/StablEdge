import type { ApprovalScope, ToolPermissionApprovalScope } from "../../../entities/chat/types";
import { INSTALL_SESSION_KEYS } from "../../../entities/chat/cardTimeouts";
import type { ApprovalTiming } from "../../../features/chat/decision-card";
import { AGENT_SSE_EVENT } from "../../../generated/ipc_constants";
import { FILE_EDIT_APPROVAL_KIND } from "../../editor/constants";
import { parseConversationCreateApproval } from "./conversationCreateApproval";
import { parseRuleProposalApproval } from "./ruleProposalApprovalPayload";
import { parseSkillScriptApproval } from "./skillScriptApprovalPayload";

export type ApprovalStatus = "pending" | "approved" | "denied" | "expired";

/**
 * 审批家族每张卡的入参：就是 `ToolPermissionCard` 收到的那些，外加算好的倒计时。
 * 注册表按它认卡（`approvalDecisionKinds`），专用卡和通用卡都从它取数据。
 */
export type ApprovalMatchInput = {
  approvalId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  status: ApprovalStatus;
  kind?: string;
  /** MCP 工具确认卡的载荷（`kind === "mcp_tool"` 时）。 */
  mcp?: unknown;
  approvalMode: "standard" | "once" | "always";
  /** 放行记账类别；决定"本轮都允许⟨类别⟩"的措辞。 */
  sessionKey?: string;
  subagentLabel?: string;
  /** 该类别能否被「本轮全部允许」买断；为假时不给总放行按钮。 */
  turnWideAllowed: boolean;
  /** `single_call` 时只允许对当前调用做允许/拒绝决定。 */
  approvalScope?: ToolPermissionApprovalScope;
  /** 长期记忆合卡（Q-286）：同组还在等的卡数（含这张），大于 1 时才有。 */
  groupSize?: number;
  onApprove: (approved: boolean, scope?: ApprovalScope) => void;
};

export type ApprovalCardInput = ApprovalMatchInput & { timing: ApprovalTiming };

type ToolOf = Pick<ApprovalMatchInput, "toolName" | "toolInput" | "kind">;

export const isFileEditApproval = ({ kind }: ToolOf) => kind === FILE_EDIT_APPROVAL_KIND;

export const isSkillInstallApproval = ({ toolName, kind }: ToolOf) =>
  toolName === "skill_install" || kind === AGENT_SSE_EVENT.SKILL_INSTALL_APPROVAL;

export const isShellExecuteApproval = ({ toolName, toolInput }: ToolOf) =>
  toolName === "shell_execute" || (toolName === "terminal" && toolInput.action === "execute");

export const ruleProposalOf = ({ toolName, toolInput, kind }: ToolOf) =>
  toolName === "rule_proposal" || kind === "rule_proposal_approval"
    ? parseRuleProposalApproval(toolInput)
    : null;

export const skillScriptOf = ({ toolName, toolInput }: ToolOf) =>
  toolName === "skill" ? parseSkillScriptApproval(toolInput) : null;

export const conversationOf = ({
  kind,
  toolInput,
  approvalId,
  status,
}: Pick<ApprovalMatchInput, "kind" | "toolInput" | "approvalId" | "status">) =>
  parseConversationCreateApproval(kind, toolInput, approvalId, status);

export const actionNameOf = (toolInput: Record<string, unknown>) =>
  typeof toolInput.action_name === "string" ? toolInput.action_name.trim() : "";

const trimmed = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** 文件修改卡的对象：入参里的路径（卡头、提醒条都写它，Agent 的动作名只兜底）。 */
export const filePathOf = (toolInput: Record<string, unknown>) =>
  trimmed(toolInput.path) || trimmed(toolInput.file_path);

/** 路径里的文件名（规则提案卡头只写文件名，完整路径在正文）。 */
export const fileNameOf = (path: string) =>
  path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

const BROWSER_TOOL = "browser";
const LOGIN_SHARING_ACTION = "set_login_sharing";

/** 浏览器开 / 关登录共享（`browser(action="set_login_sharing", enabled, reason)`）。 */
export const loginSharingOf = ({ toolName, toolInput }: ToolOf) =>
  toolName === BROWSER_TOOL && toolInput.action === LOGIN_SHARING_ACTION
    ? { enabled: toolInput.enabled !== false, reason: trimmed(toolInput.reason) }
    : null;

/**
 * 旧版 sidecar 或历史卡片不带限时类别时，按卡片自身信息推断，粒度与
 * `tool_confirm._timeout_category` 一致（记忆 / 浏览器认不出时归入"其他"）。
 */
export function approvalCategoryOf(input: ApprovalMatchInput): string {
  if (ruleProposalOf(input)) return "rule_proposal";
  if (skillScriptOf(input)) return "skill_script";
  if (isSkillInstallApproval(input) || INSTALL_SESSION_KEYS.has(input.sessionKey ?? "")) {
    return "install";
  }
  if (isFileEditApproval(input)) return "file_edit";
  if (isShellExecuteApproval(input)) return "shell";
  return "other";
}
