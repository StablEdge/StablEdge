/**
 * 对话内 MCP 确认卡的载荷（SSE `tool_permission_request.mcp`，见 sidecar
 * `mcp_approval.card_fields`）。外部数据一律按 unknown 缩窄；缺必要字段时返回 null，
 * 由通用确认卡兜底。
 */
import {
  APPROVAL_ANNOTATION_KEYS,
  CHANGED_DIFF_CURRENT,
  CHANGED_DIFF_KEY,
  CHANGED_DIFF_PREVIOUS,
  DECISION,
  DECISION_ORDER,
  type McpDecision,
} from "../constants";

/**
 * 对话安全档关仍弹卡的原因（宿主 `ApprovalCard::ask_reason`）→ 卡片说明文案的 i18n 键。
 * `mcp/constants.ts` 已到常量文件行数上限，放在这里。
 */
export const MCP_ASK_REASON_KEY = "ask_reason";
export const MCP_ASK_REASON_I18N = {
  policy_ask: "mcp.approval.askReason.policy",
  user_ask_rule: "mcp.approval.askReason.userRule",
  server_requires: "mcp.approval.askReason.serverRequires",
} as const;
export type McpAskReason = keyof typeof MCP_ASK_REASON_I18N;

function parseAskReason(value: unknown): McpAskReason | null {
  return typeof value === "string" && Object.hasOwn(MCP_ASK_REASON_I18N, value)
    ? (value as McpAskReason)
    : null;
}

export interface McpApprovalPayload {
  server: string;
  scope: string;
  tool: string;
  title: string;
  /** 契约名 → 布尔，只保留四个已登记的注解键。 */
  annotations: Record<string, boolean>;
  annotationsSelfReported: boolean;
  /** 按卡片展示顺序排好、且一定含 `deny`。 */
  choices: McpDecision[];
  destination: string | null;
  requiresUserInteraction: boolean;
  /**
   * 工具定义自上次确认后有变化时的旧 / 新定义（sidecar `app/mcp/approval_diff.py` 清洗后的
   * `changed_diff`）；没有变化或格式不对时 null。
   */
  changedDiff: McpChangedDiff | null;
  /** 安全档关仍要问的原因；安全档开或未知值时 null。 */
  askReason: McpAskReason | null;
}

export interface McpChangedDiff {
  /** 宿主找不到旧定义时为 null。 */
  previous: Record<string, unknown> | null;
  current: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseChoices(value: unknown): McpDecision[] {
  const given = new Set(Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);
  // 拒绝始终可选：宿主漏给时也不能让卡片只剩放行按钮。
  given.add(DECISION.DENY);
  return DECISION_ORDER.filter((decision) => given.has(decision));
}

function parseAnnotations(value: unknown): Record<string, boolean> {
  const record = asRecord(value) ?? {};
  const out: Record<string, boolean> = {};
  for (const key of APPROVAL_ANNOTATION_KEYS) {
    if (typeof record[key] === "boolean") out[key] = record[key];
  }
  return out;
}

function parseChangedDiff(value: unknown): McpChangedDiff | null {
  const record = asRecord(value);
  const current = asRecord(record?.[CHANGED_DIFF_CURRENT]);
  if (!record || !current) return null;
  return { previous: asRecord(record[CHANGED_DIFF_PREVIOUS]), current };
}

export function parseMcpApproval(value: unknown): McpApprovalPayload | null {
  const record = asRecord(value);
  if (!record) return null;
  const server = str(record.server);
  const tool = str(record.tool);
  if (!server || !tool) return null;
  return {
    server,
    scope: str(record.scope),
    tool,
    title: str(record.title),
    annotations: parseAnnotations(record.annotations),
    annotationsSelfReported: record.annotations_self_reported !== false,
    choices: parseChoices(record.choices),
    destination: str(record.destination) || null,
    requiresUserInteraction: record.requires_user_interaction === true,
    changedDiff: parseChangedDiff(record[CHANGED_DIFF_KEY]),
    askReason: parseAskReason(record[MCP_ASK_REASON_KEY]),
  };
}
