/**
 * 手机审批卡详情里能力类卡片的拼装：MCP 工具调用、MCP / CLI 安装、Skill 安装。认不出返回 null，
 * 判定顺序由 bridgeApprovalParts.ts 的 `approvalPart` 定。只引用桌面卡片的载荷解析器（.ts），
 * 不引 React 组件。
 */
import { parseSessionOrigin } from "../../components/Chat/chatCards/sessionOrigin";
import {
  APPROVAL_KIND_ABILITY_INSTALL,
  RISK_EXISTING_ENTRY_KEPT,
} from "../abilities/install-approval/constants";
import { parseInstallApproval } from "../abilities/install-approval/installApprovalPayload";
import { toVisibleText } from "../abilities/install-approval/visibleText";
import { parseMcpApproval } from "../abilities/mcp/chat/mcpApprovalPayload";
import { APPROVAL_KIND_MCP_TOOL } from "../abilities/mcp/constants";
import {
  APPROVAL_LIMITS as LIMIT,
  APPROVAL_TEXT_KEY as KEY,
  Card,
  RISK_HIGH,
  asRecord,
  compactInput,
  quoteArg,
  str,
  type ApprovalPart,
  type Loose,
} from "./bridgeApprovalKit";
import { bracketed, clauseJoiner, phoneText } from "./bridgeText";

/** 与 AGENT_SSE_EVENT.SKILL_INSTALL_APPROVAL 同值（不引带 i18n 的常量）。 */
const SKILL_INSTALL_KIND = "skill_install";

function externalOf(input: Loose): string | null {
  const origin = parseSessionOrigin(input);
  if (!origin) return null;
  return origin.issueTitle ?? phoneText(KEY.EXTERNAL_UNKNOWN);
}

export function mcpPart(metadata: Loose, input: Loose, card: Card): ApprovalPart | null {
  if (str(metadata.kind) !== APPROVAL_KIND_MCP_TOOL) return null;
  const payload = parseMcpApproval(metadata.mcp);
  if (!payload) return null;
  const codes: string[] = [];
  if (payload.annotations.destructive === true) codes.push("destructive");
  if (payload.annotations.open_world === true) codes.push("open_world");
  if (payload.annotations.read_only === true) codes.push("read_only");
  if (codes.length > 0 && payload.annotationsSelfReported) codes.push("self_reported");
  if (payload.changedDiff) codes.push("definition_changed");
  if (payload.requiresUserInteraction) codes.push("requires_user_interaction");
  const tool = `${payload.server}/${payload.tool}`;
  const target = payload.destination ? `${tool} → ${payload.destination}` : tool;
  return {
    kind: "mcp",
    title: payload.title || undefined,
    target: card.line(target, LIMIT.TARGET),
    detail: card.json(compactInput(input)),
    codes,
    high: payload.annotations.destructive === true || payload.changedDiff !== null,
  };
}

export function abilityInstallPart(metadata: Loose, input: Loose, card: Card): ApprovalPart | null {
  if (str(metadata.kind) !== APPROVAL_KIND_ABILITY_INSTALL) return null;
  const payload = parseInstallApproval(input);
  const external = externalOf(input);
  if (!payload) {
    // 与桌面 InstallPayloadInvalidCard 一致：载荷不完整只能拒绝，原文给手机看。
    return {
      kind: "ability_install",
      detail: card.json(compactInput(input)),
      allow: false,
      external,
    };
  }
  const codes = new Set<string>();
  // 条目超出上限时，没带上的条目风险也要算进总风险。
  payload.items.forEach((item) => item.risk.forEach((code) => codes.add(code)));
  const items = card.list(payload.items, LIMIT.ITEMS).map((item) => {
    const env = card
      .list(item.envNames, LIMIT.ITEM_ENV)
      .map((name) => card.line(toVisibleText(name), LIMIT.ITEM_ENV_CHARS));
    const cmd = [item.command, ...item.args.map(quoteArg)].join(" ");
    return {
      name: card.line(toVisibleText(item.name), LIMIT.ITEM_NAME),
      cmd: card.text(toVisibleText(cmd), LIMIT.ITEM_CMD),
      ...(env.length > 0 ? { env } : {}),
      ...(item.risk.length > 0 ? { risk: item.risk } : {}),
    };
  });
  const names = payload.items.map((item) => toVisibleText(item.name)).join(", ");
  const serious = [...codes].some((code) => code !== RISK_EXISTING_ENTRY_KEPT);
  return {
    kind: "ability_install",
    target: card.line(`${payload.subject}: ${names}`, LIMIT.TARGET),
    items,
    codes: [...codes],
    high: serious || external !== null,
    external,
    singleCall: true,
  };
}

type SkillRisk = { code: string; level: string; message: string };

/** 宿主 `SkillInstallRisk {code, level, message}`；兼容只给字符串的旧载荷。 */
function skillRisks(value: unknown): SkillRisk[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): SkillRisk[] => {
    if (typeof item === "string") return item ? [{ code: item, level: "", message: "" }] : [];
    const record = asRecord(item);
    const code = str(record.code);
    return code ? [{ code, level: str(record.level), message: str(record.message) }] : [];
  });
}

export function skillInstallPart(
  metadata: Loose,
  toolName: string,
  input: Loose,
  card: Card,
): ApprovalPart | null {
  if (toolName !== "skill_install" && str(metadata.kind) !== SKILL_INSTALL_KIND) return null;
  const external = externalOf(input);
  const single = asRecord(input.candidate);
  const candidates = Array.isArray(input.candidates)
    ? input.candidates.map(asRecord)
    : Object.keys(single).length > 0
      ? [single]
      : [];
  const source = str(input.source);
  if (candidates.length === 0 || !source) {
    // sidecar 取不到预览（"reject and preview again"）：只能拒绝。
    return {
      kind: "skill_install",
      detail: card.json(compactInput(input)),
      allow: false,
      external,
    };
  }
  const all = [...skillRisks(input.risks)];
  candidates.forEach((candidate) => all.push(...skillRisks(candidate.risks)));
  const nameOf = (candidate: Loose) => str(candidate.name) || str(candidate.id);
  const items = card.list(candidates, LIMIT.ITEMS).map((candidate) => {
    const risks = [...new Set(skillRisks(candidate.risks).map((risk) => risk.code))];
    const files = typeof candidate.file_count === "number" ? candidate.file_count : null;
    const count = files === null ? "" : bracketed(phoneText(KEY.FILE_COUNT, { count: files }));
    const cmd = `${source}${count}`;
    return {
      name: card.line(toVisibleText(nameOf(candidate)), LIMIT.ITEM_NAME),
      cmd: card.text(toVisibleText(cmd), LIMIT.ITEM_CMD),
      ...(risks.length > 0 ? { risk: risks } : {}),
    };
  });
  const trust = str(input.source_trust);
  const codes = [
    ...(trust ? [`source_trust:${trust}`] : []),
    ...new Set(all.map((risk) => risk.code)),
  ];
  const highRisks = all.filter((risk) => risk.level === RISK_HIGH);
  const messages = [...new Set(highRisks.map((risk) => risk.message).filter(Boolean))];
  const reason = messages.join(clauseJoiner());
  return {
    kind: "skill_install",
    target: card.line(`skill: ${toVisibleText(candidates.map(nameOf).join(", "))}`, LIMIT.TARGET),
    items,
    codes,
    high: highRisks.length > 0 || trust === "untrusted" || external !== null,
    reason: reason || undefined,
    external,
  };
}
