import type { ReactNode } from "react";
import { CalendarClock, PackagePlus, Plug, TriangleAlert } from "../../../shared/ui/icons";
import { createDecisionRegistry, type DecisionKind } from "../../../features/chat/decision-card";
import { mcpApprovalOf } from "../../../features/abilities/mcp/chat";
import {
  APPROVAL_KIND_ABILITY_INSTALL,
  INSTALL_INVALID_TITLE_KEY,
  INSTALL_TITLE_KEY_PREFIX,
  installApprovalOf,
} from "../../../features/abilities/install-approval";
import { scheduleApprovalOf } from "../../../features/thread-schedule";
import {
  isDriveApproval,
  knowledgeApprovalSubject,
  parseKnowledgeApproval,
} from "../../../features/knowledge-tool";
import { parseMemoryApproval } from "./memoryApprovalPayload";
import { getToolDisplay } from "./toolDisplay";
import { SkillScriptApprovalBody, ToolInputBody } from "./ApprovalDetails";
import {
  ConversationCreateBody,
  InstallDetail,
  InstallInvalidKindCard,
  InstallKindCard,
  KnowledgeBody,
  McpKindCard,
  MemoryBody,
  RuleProposalBody,
  ScheduleKindCard,
} from "./approvalKindCards";
import {
  actionNameOf,
  conversationOf,
  fileNameOf,
  filePathOf,
  isFileEditApproval,
  isShellExecuteApproval,
  isSkillInstallApproval,
  loginSharingOf,
  ruleProposalOf,
  skillScriptOf,
  type ApprovalCardInput,
} from "./approvalInput";

type ApprovalKind = DecisionKind<ApprovalCardInput>;

/** 专用卡的 kind；`install_invalid` 只给拒绝，按 kind 挑专用卡时要把它和正常安装卡分开。 */
export const APPROVAL_KIND = {
  MCP_TOOL: "mcp_tool",
  INSTALL: "install",
  SCHEDULE: "schedule",
  INSTALL_INVALID: "install_invalid",
  FILE_EDIT: "file_edit",
  RULE_PROPOSAL: "rule_proposal",
  SKILL_SCRIPT: "skill_script",
  MEMORY: "memory",
  KNOWLEDGE: "knowledge",
  CONVERSATION_CREATE: "conversation_create",
  LOGIN_SHARING: "login_sharing",
  SKILL: "skill",
  SHELL: "shell",
  GENERIC: "generic",
} as const;

const NAMES_SEPARATOR = ", ";
/** 没有专门摘要的卡：Agent 给的动作名，没给就是工具名。 */
const toolSummary = ({ toolInput, toolName }: ApprovalCardInput) =>
  actionNameOf(toolInput) || toolName;
/** 登录共享开 / 关两种卡头标题；结局行统一写「切换登录共享」。 */
const LOGIN_SHARING_TITLE = {
  ON: "permission.loginSharing.on",
  OFF: "permission.loginSharing.off",
} as const;

/*
 * 摘要只说对象、先取结构化字段（用户 12-01 定，设计稿 schedule-card-slim 其他卡片盘点 A②）：
 * 定时 = 标题、新建对话 = 对话标题、记忆 = 记忆标题、知识库 = 文档名、安装 = 条目名、规则 = 文件名、
 * MCP = server · tool、文件修改 = 路径；Agent 填的 `action_name` 只兜底。
 * 标题用动词（修改记忆 / 修改知识库 / 修改规则 / 开启登录共享……），不再落到「工具确认」。
 */

/**
 * 审批家族的卡。注册顺序即优先级，和原来的分派一致：
 * 1. 专用卡（自己画整张卡、带自己的状态）：MCP 工具 › 安装 › 定时 › 安装载荷无效；
 * 2. 通用确认卡按正文分：文件修改 › 规则提案 › 技能脚本 › 记忆 › 知识库 › 建对话 › 技能 › 命令 › 其他。
 * 通用卡的卡头、按钮由 `GenericApprovalCard` 统一画，这里只给标题键和正文。
 *
 * 图标：专用卡的卡头图标固定，登记的 `icon` 和卡头一致；通用卡的卡头图标随工具名走
 * `getToolDisplay`（同一种卡也可能不同，如技能 / 装技能），所以不登记。取图标一律走 `approvalIcon`。
 */
export const approvalDecisionRegistry = createDecisionRegistry<ApprovalCardInput>("approval");

const ENTRIES: ApprovalKind[] = [
  {
    kind: APPROVAL_KIND.MCP_TOOL,
    match: ({ kind, mcp }) => mcpApprovalOf(kind, mcp) !== null,
    icon: Plug,
    titleKey: "mcp.approval.title",
    summary: ({ kind, mcp }) => {
      const payload = mcpApprovalOf(kind, mcp);
      return payload ? `${payload.server} · ${payload.tool}` : "";
    },
    Card: McpKindCard,
    Detail: ToolInputBody,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.INSTALL,
    match: ({ kind, toolInput }) => installApprovalOf(kind, toolInput) !== null,
    icon: PackagePlus,
    titleKey: `${INSTALL_TITLE_KEY_PREFIX}mcp`,
    titleKeyOf: ({ kind, toolInput }) =>
      `${INSTALL_TITLE_KEY_PREFIX}${installApprovalOf(kind, toolInput)?.subject ?? "mcp"}`,
    summary: ({ kind, toolInput }) =>
      (installApprovalOf(kind, toolInput)?.items ?? [])
        .map((item) => item.name)
        .join(NAMES_SEPARATOR),
    Card: InstallKindCard,
    Detail: InstallDetail,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.SCHEDULE,
    match: ({ kind, toolName, toolInput }) =>
      scheduleApprovalOf(kind, toolName, toolInput) !== null,
    icon: CalendarClock,
    titleKey: "thread_schedule.confirm.title",
    summary: ({ kind, toolName, toolInput }) =>
      scheduleApprovalOf(kind, toolName, toolInput)?.title ?? "",
    Card: ScheduleKindCard,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.INSTALL_INVALID,
    match: ({ kind }) => kind === APPROVAL_KIND_ABILITY_INSTALL,
    icon: TriangleAlert,
    titleKey: INSTALL_INVALID_TITLE_KEY,
    summary: () => "",
    Card: InstallInvalidKindCard,
    Detail: ToolInputBody,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.FILE_EDIT,
    match: isFileEditApproval,
    titleKey: "permission.fileEdit",
    outcomeKey: "permission.outcome.fileEdit",
    summary: (input) => filePathOf(input.toolInput) || toolSummary(input),
    navigable: true,
    batchable: true,
  },
  {
    kind: APPROVAL_KIND.RULE_PROPOSAL,
    match: (input) => ruleProposalOf(input) !== null,
    titleKey: "permission.outcome.ruleProposal",
    outcomeKey: "permission.outcome.ruleProposal",
    summary: (input) => fileNameOf(ruleProposalOf(input)?.targetPath ?? ""),
    Body: RuleProposalBody,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.SKILL_SCRIPT,
    match: (input) => skillScriptOf(input) !== null,
    titleKey: "permission.skill",
    outcomeKey: "permission.outcome.skillScript",
    summary: toolSummary,
    Body: SkillScriptApprovalBody,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.MEMORY,
    match: ({ toolName, toolInput }) => parseMemoryApproval(toolName, toolInput) !== null,
    titleKey: "permission.outcome.memory",
    outcomeKey: "permission.outcome.memory",
    summary: (input) =>
      parseMemoryApproval(input.toolName, input.toolInput)?.title || toolSummary(input),
    Body: MemoryBody,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.KNOWLEDGE,
    match: ({ toolName, toolInput }) => parseKnowledgeApproval(toolName, toolInput) !== null,
    titleKey: "permission.outcome.knowledge",
    titleKeyOf: ({ toolName, toolInput }) => {
      const payload = parseKnowledgeApproval(toolName, toolInput);
      return payload && isDriveApproval(payload)
        ? "permission.outcome.drive"
        : "permission.outcome.knowledge";
    },
    outcomeKey: "permission.outcome.knowledge",
    summary: (input) => {
      const payload = parseKnowledgeApproval(input.toolName, input.toolInput);
      return (payload && knowledgeApprovalSubject(payload)) || toolSummary(input);
    },
    Body: KnowledgeBody,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.CONVERSATION_CREATE,
    match: (input) => conversationOf(input) !== null,
    titleKey: "permission.conversationCreate",
    outcomeKey: "permission.outcome.conversationCreate",
    summary: (input) => conversationOf(input)?.title || toolSummary(input),
    Body: ConversationCreateBody,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.LOGIN_SHARING,
    match: (input) => loginSharingOf(input) !== null,
    titleKey: LOGIN_SHARING_TITLE.ON,
    titleKeyOf: (input) =>
      loginSharingOf(input)?.enabled === false ? LOGIN_SHARING_TITLE.OFF : LOGIN_SHARING_TITLE.ON,
    outcomeKey: "permission.outcome.loginSharing",
    summary: (input) => loginSharingOf(input)?.reason || actionNameOf(input.toolInput),
    Body: ToolInputBody,
    navigable: true,
    batchable: false,
  },
  {
    kind: APPROVAL_KIND.SKILL,
    match: (input) => input.toolName === "skill" || isSkillInstallApproval(input),
    titleKey: "permission.skill",
    outcomeKey: "permission.outcome.skill",
    summary: toolSummary,
    Body: ToolInputBody,
    navigable: true,
    batchable: true,
  },
  {
    kind: APPROVAL_KIND.SHELL,
    match: isShellExecuteApproval,
    titleKey: "permission.shell",
    outcomeKey: "permission.outcome.shell",
    summary: ({ toolInput, toolName }) =>
      actionNameOf(toolInput) ||
      (typeof toolInput.command === "string" ? toolInput.command : toolName),
    Body: ToolInputBody,
    navigable: true,
    batchable: true,
  },
];

/** 兜底：认不出的工具都落到这张通用卡。注册在最后，谁都认。 */
const GENERIC_ENTRY: ApprovalKind = {
  kind: APPROVAL_KIND.GENERIC,
  match: () => true,
  titleKey: "permission.generic",
  outcomeKey: "permission.outcome.generic",
  summary: toolSummary,
  Body: ToolInputBody,
  navigable: true,
  batchable: true,
};

/** 按注册顺序列出的全部卡种（测试与镜像摘要按它对照）。 */
export const APPROVAL_DECISION_KINDS: readonly ApprovalKind[] = [...ENTRIES, GENERIC_ENTRY];
for (const entry of APPROVAL_DECISION_KINDS) approvalDecisionRegistry.register(entry);

export function resolveApprovalKind(input: ApprovalCardInput): ApprovalKind {
  return approvalDecisionRegistry.resolve(input) ?? GENERIC_ENTRY;
}

/**
 * 审批卡图标的唯一出处：登记了 `icon` 的专用卡用它，其余随工具名走 `getToolDisplay`。
 * 通用卡卡头就用这里的结果，提醒条、导航以后也从这里取，同一张卡在各处只有一个图标。
 */
export function approvalIcon(
  entry: ApprovalKind,
  input: Pick<ApprovalCardInput, "toolName">,
  size: number,
): ReactNode {
  const Icon = entry.icon;
  return Icon ? <Icon size={size} /> : getToolDisplay(input.toolName, size).icon;
}

/** 规则提案只能对这一次调用作答，不给「本轮都允许」。 */
export function isSingleCallApproval(entry: ApprovalKind, input: ApprovalCardInput): boolean {
  return input.approvalScope === "single_call" || entry.kind === APPROVAL_KIND.RULE_PROPOSAL;
}
