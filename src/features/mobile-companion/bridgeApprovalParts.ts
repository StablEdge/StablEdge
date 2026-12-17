/**
 * 手机审批卡详情的分类拼装：每类一个函数，认不出返回 null 交给下一个，判定顺序与桌面
 * ToolPermissionCard 一致。只引用桌面卡片的载荷解析器（.ts），不引 React 组件。
 * 卡片里的固定词句按桌面当前语言取文案（bridgeText），不在这里写死。
 * 能力类卡片（MCP 调用、MCP / CLI 安装、Skill 安装）在 bridgeApprovalAbilityParts.ts。
 */
import { parseConversationCreateApproval } from "../../components/Chat/chatCards/conversationCreateApproval";
import { parseMemoryApproval } from "../../components/Chat/chatCards/memoryApprovalPayload";
import { parseRuleProposalApproval } from "../../components/Chat/chatCards/ruleProposalApprovalPayload";
import { parseSkillScriptApproval } from "../../components/Chat/chatCards/skillScriptApprovalPayload";
import {
  DRIVE_ACTION_FAVORITE,
  DRIVE_ACTION_MKDIR,
  DRIVE_ACTION_REPLACE,
  DRIVE_ACTION_UPLOAD,
} from "../knowledge-tool/driveApprovalPayload";
import {
  KNOWLEDGE_ACTION_RENAME,
  KNOWLEDGE_ACTION_UPDATE,
  parseKnowledgeApproval,
  type KnowledgeApprovalPayload,
} from "../knowledge-tool/knowledgeApprovalPayload";
import { abilityInstallPart, mcpPart, skillInstallPart } from "./bridgeApprovalAbilityParts";
import {
  APPROVAL_LIMITS as LIMIT,
  APPROVAL_TEXT_KEY as KEY,
  Card,
  DiffBuilder,
  compactInput,
  fileDiff,
  quoteArg,
  str,
  strings,
  unifiedDiff,
  type ApprovalPart,
  type Loose,
  type MobileApprovalDiff,
} from "./bridgeApprovalKit";
import { bracketed, colon, labeled, phoneText } from "./bridgeText";

/** 与 FILE_EDIT_APPROVAL_KIND 同值（不引带 i18n 的 editor 常量）。 */
const FILE_EDIT_KIND = "file_edit";
const RULE_PROPOSAL_KIND = "rule_proposal_approval";
const LOGIN_SHARING_ACTION = "set_login_sharing";

/** 「标签：值」一行；值为空也保留标签和冒号。 */
const field = (key: string, value: string) => `${phoneText(key)}${colon()}${value}`;

function rulePart(
  metadata: Loose,
  toolName: string,
  input: Loose,
  card: Card,
): ApprovalPart | null {
  if (toolName !== "rule_proposal" && str(metadata.kind) !== RULE_PROPOSAL_KIND) return null;
  const payload = parseRuleProposalApproval(input);
  if (!payload) return null;
  const codes: string[] = [];
  if (payload.overrideImpact) codes.push("override_impact");
  if (payload.replacesLegacy.length > 0) codes.push("replaces_legacy");
  return {
    kind: "rule",
    target: card.line(payload.targetPath, LIMIT.TARGET),
    diff: unifiedDiff(payload.unifiedDiff, card),
    codes,
    singleCall: true,
  };
}

function skillScriptPart(toolName: string, input: Loose, card: Card): ApprovalPart | null {
  if (toolName !== "skill") return null;
  const payload = parseSkillScriptApproval(input);
  if (!payload) return null;
  // 与桌面 Skill 脚本确认卡用同一组文案。
  const from = phoneText(
    payload.networkSource === "declared"
      ? "permission.skillScript.networkDeclared"
      : "permission.skillScript.networkExplicit",
  );
  // 脚本总能联网；声明的域名只作为「需要联网」的附注。
  const declared = payload.networkHosts.length
    ? bracketed(`${from}${colon()}${payload.networkHosts.join(", ")}`)
    : "";
  const network = `${phoneText("permission.skillScript.networkAny")}${declared}`;
  const lines = [
    field("permission.skillScript.skill", payload.skillName),
    field("permission.skillScript.path", payload.path),
    field("permission.skillScript.runtime", payload.runtime),
    phoneText("permission.skillScript.timeout", { seconds: payload.timeoutSeconds }),
    field("permission.skillScript.network", network),
    phoneText("permission.skillScript.localServicesRisk"),
    ...(payload.argv.length > 0
      ? [field("permission.skillScript.argv", JSON.stringify(payload.argv))]
      : []),
  ];
  return {
    kind: "skill_script",
    target: card.line(payload.skillName, LIMIT.TARGET),
    detail: card.text(lines.join("\n"), LIMIT.DETAIL),
    codes: ["network"],
  };
}

/** Q-286 的提示行：与已有条目相近、额度与查重读不到、同一条还有别的卡在等（与桌面卡同文案）。 */
function memoryNotes(
  metadata: Loose,
  payload: NonNullable<ReturnType<typeof parseMemoryApproval>>,
): string {
  const groupSize = typeof metadata.groupSize === "number" ? metadata.groupSize : 1;
  const notes = [
    payload.similarTo
      ? phoneText("permission.memory.similarHint", {
          title: payload.similarTo.title || payload.similarTo.id,
        })
      : "",
    payload.contextUnavailable ? phoneText("permission.memory.contextUnavailable") : "",
    groupSize > 1 ? phoneText("permission.memory.groupHint", { others: groupSize - 1 }) : "",
  ].filter(Boolean);
  return notes.length > 0 ? `\n${notes.join("\n")}` : "";
}

function memoryPart(
  metadata: Loose,
  toolName: string,
  input: Loose,
  card: Card,
): ApprovalPart | null {
  const payload = parseMemoryApproval(toolName, input);
  if (!payload) return null;
  const kind =
    payload.currentKind && payload.kind && payload.currentKind !== payload.kind
      ? `${payload.currentKind}→${payload.kind}`
      : (payload.kind ?? payload.currentKind ?? "");
  const target = [payload.scope ?? "", kind, payload.title].filter(Boolean).join("/");
  if (payload.summaryTruncated) card.truncated = true;
  const tags = payload.tags.length > 0 ? `\n${payload.tags.map((tag) => `#${tag}`).join(" ")}` : "";
  return {
    kind: "memory",
    target: target ? card.line(target, LIMIT.TARGET) : undefined,
    detail:
      card.text(`${payload.summary}${tags}${memoryNotes(metadata, payload)}`, LIMIT.DETAIL) ||
      undefined,
  };
}

function knowledgeText(payload: KnowledgeApprovalPayload): { target: string; detail?: string } {
  switch (payload.action) {
    case KNOWLEDGE_ACTION_UPDATE:
      return { target: payload.name, detail: `${payload.beforeChars} → ${payload.afterChars}` };
    case KNOWLEDGE_ACTION_RENAME:
      return { target: `${payload.oldName} → ${payload.newName}` };
    case DRIVE_ACTION_MKDIR:
      return { target: [payload.parentName, payload.name].filter(Boolean).join("/") };
    case DRIVE_ACTION_UPLOAD: {
      const size = payload.sizeBytes === null ? "" : `${payload.sizeBytes} B`;
      return {
        target: [payload.parentName, payload.fileName].filter(Boolean).join("/"),
        detail: [payload.localPath, size].filter(Boolean).join("\n"),
      };
    }
    case DRIVE_ACTION_REPLACE: {
      const known = payload.oldSizeBytes !== null || payload.newSizeBytes !== null;
      const sizes = known
        ? `${payload.oldSizeBytes ?? "?"} B → ${payload.newSizeBytes ?? "?"} B`
        : "";
      return {
        target: payload.name,
        detail: [payload.localPath, sizes].filter(Boolean).join("\n"),
      };
    }
    case DRIVE_ACTION_FAVORITE:
      return { target: payload.name, detail: payload.favorited ? "★" : "☆" };
  }
}

function knowledgePart(toolName: string, input: Loose, card: Card): ApprovalPart | null {
  const payload = parseKnowledgeApproval(toolName, input);
  if (!payload) return null;
  const { target, detail } = knowledgeText(payload);
  let diff: MobileApprovalDiff | undefined;
  if (payload.action === KNOWLEDGE_ACTION_UPDATE) {
    const builder = new DiffBuilder();
    for (const hunk of payload.hunks) {
      builder.gap();
      builder.replace(hunk.before, hunk.after);
      if (hunk.beforeTruncated || hunk.afterTruncated) builder.partial = true;
    }
    if (payload.omittedHunks > 0) builder.partial = true;
    diff = builder.build(card);
  }
  return {
    kind: "knowledge",
    target: target ? card.line(target, LIMIT.TARGET) : undefined,
    detail: detail ? card.text(detail, LIMIT.DETAIL) : undefined,
    diff,
  };
}

function conversationPart(metadata: Loose, input: Loose, card: Card): ApprovalPart | null {
  const payload = parseConversationCreateApproval(str(metadata.kind) || undefined, input);
  if (!payload) return null;
  let target: string | undefined;
  if (payload.target) {
    const name = payload.target.global ? phoneText(KEY.GLOBAL) : payload.target.name;
    const label = payload.target.crossProject ? labeled(phoneText(KEY.CROSS_PROJECT), name) : name;
    target = card.line(label, LIMIT.TARGET);
  }
  const body = payload.title ? `${payload.title}\n\n${payload.message}` : payload.message;
  return {
    kind: "conversation",
    target,
    detail: card.text(body, LIMIT.DETAIL) || undefined,
    codes: payload.target?.crossProject ? ["cross_project"] : [],
  };
}

function filePart(metadata: Loose, input: Loose, card: Card): ApprovalPart | null {
  if (str(metadata.kind) !== FILE_EDIT_KIND) return null;
  const path = str(input.path) || str(input.file_path);
  const diff = fileDiff(input, card);
  return {
    kind: "file",
    target: path ? card.line(path, LIMIT.TARGET) : undefined,
    diff,
    detail: diff ? undefined : card.json(compactInput(input)),
  };
}

function shellPart(toolName: string, input: Loose, card: Card): ApprovalPart | null {
  const isShell =
    toolName === "shell_execute" || (toolName === "terminal" && input.action === "execute");
  if (!isShell) return null;
  const command = str(input.command);
  const script = str(input.script_path);
  const args = strings(input.argv ?? input.args);
  const detail = command.trim()
    ? command
    : script
      ? [script, ...args.map(quoteArg)].join(" ")
      : JSON.stringify(compactInput(input));
  const cwd = str(input.working_directory).trim();
  return {
    kind: "shell",
    target: cwd ? card.line(cwd, LIMIT.TARGET) : undefined,
    detail: card.text(detail, LIMIT.DETAIL),
    codes: strings(input.secret_env).map((name) => `secret_env:${name}`),
  };
}

function browserPart(toolName: string, input: Loose, card: Card): ApprovalPart | null {
  if (toolName !== "browser" || input.action !== LOGIN_SHARING_ACTION) return null;
  const reason = str(input.reason).trim();
  const state = phoneText(input.enabled === true ? KEY.LOGIN_SHARING_ON : KEY.LOGIN_SHARING_OFF);
  return {
    kind: "browser",
    detail: card.text(reason ? `${state}\n${reason}` : state, LIMIT.DETAIL),
  };
}

/** 按 ToolPermissionCard 的顺序认类别：能力专用卡（MCP / 安装）优先，其余按卡片正文的判定顺序。 */
export function approvalPart(
  metadata: Loose,
  toolName: string,
  input: Loose,
  card: Card,
): ApprovalPart {
  return (
    mcpPart(metadata, input, card) ??
    abilityInstallPart(metadata, input, card) ??
    rulePart(metadata, toolName, input, card) ??
    skillScriptPart(toolName, input, card) ??
    memoryPart(metadata, toolName, input, card) ??
    knowledgePart(toolName, input, card) ??
    conversationPart(metadata, input, card) ??
    skillInstallPart(metadata, toolName, input, card) ??
    filePart(metadata, input, card) ??
    shellPart(toolName, input, card) ??
    browserPart(toolName, input, card) ?? { kind: "other", detail: card.json(compactInput(input)) }
  );
}
