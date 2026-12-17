/**
 * 审批卡的「发起方」标注（只展示）。字段由 sidecar 按宿主判定写入
 * （`python/app/issues_gate/session_origin.py`，字段名同名）；这里再做一次形状与协议校验，
 * 链接只认 http / https，标题按纯文本渲染（不当 HTML）。
 */

export const SESSION_ORIGIN_FIELD = "session_origin";
/**
 * 只有这几类审批卡带发起方标注（sidecar `needs_origin` 同口径）：Skill 安装 commit 卡，
 * 以及 cli_install / mcp_install 的安装审批卡（Q359，这两个工具只在 commit 时弹卡）。
 */
export const SESSION_ORIGIN_TOOL_NAMES: ReadonlySet<string> = new Set([
  "skill_install",
  "cli_install",
  "mcp_install",
]);
const LINK_PROTOCOLS = new Set(["http:", "https:"]);

export interface SessionOrigin {
  issueTitle: string | null;
  issueLink: string | null;
}

export function safeOriginLink(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return LINK_PROTOCOLS.has(url.protocol) && url.host ? url.href : null;
  } catch {
    return null;
  }
}

/** 形状不对时的标注：按外部会话处理，标题和链接缺省。 */
const MALFORMED_EXTERNAL: SessionOrigin = { issueTitle: null, issueLink: null };

/**
 * 审批卡输入 → 标注；`null` 表示不标（本人会话）。
 *
 * - 字段**缺失**（`undefined`）：不标。sidecar 只在宿主明确说不是外部时不写这个字段，
 *   而历史消息回放时卡片输入里也没有它，此时无从区分；「缺失也按外部处理」放到 0.4.6。
 * - 字段**存在但形状不对**（不是对象、是数组，或 `external` 不是布尔值）：fail closed，
 *   按外部会话标注，标题与链接缺省（Q359）。`null` 也算形状不对：sidecar
 *   （`issues_gate/session_origin.py::with_session_origin`）不标时直接不写字段，从不写 null。
 * - `{ external: false }`：宿主明确说不是外部，不标。
 */
export function parseSessionOrigin(toolInput: Record<string, unknown>): SessionOrigin | null {
  const raw = toolInput[SESSION_ORIGIN_FIELD];
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...MALFORMED_EXTERNAL };
  const origin = raw as Record<string, unknown>;
  if (typeof origin.external !== "boolean") return { ...MALFORMED_EXTERNAL };
  if (!origin.external) return null;
  const title = typeof origin.issue_title === "string" ? origin.issue_title.trim() : "";
  return {
    issueTitle: title || null,
    issueLink: title ? safeOriginLink(origin.issue_link) : null,
  };
}
