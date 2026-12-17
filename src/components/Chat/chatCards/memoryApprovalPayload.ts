import type { MemoryKind } from "../../../generated/memoryProtocol";
import {
  MEMORY_SCOPE_THREAD,
  type MemoryCardScope,
} from "../../../features/chat/memory-card/constants";

const MEMORY_WRITE_ACTIONS = new Set(["append", "update", "forget"]);

export interface MemoryApprovalPayload {
  action: "append" | "update" | "forget";
  /** 本对话记忆正常不进审批卡，认出来只为显示对的范围文案。 */
  scope: MemoryCardScope | null;
  /** 本次请求的种类；`update` 未改种类时为空。 */
  kind: MemoryKind | null;
  /** 修改 / 删除对象当前的种类（sidecar 读到时才有）。 */
  currentKind: MemoryKind | null;
  /** 写入后的标题：本次给的标题，否则沿用当前标题。 */
  title: string;
  summary: string;
  summaryTruncated: boolean;
  textChars: number;
  tags: string[];
  /** 写成深刻记忆时，目标范围除这条之外的已用额度。 */
  deepUsage: { entries: number; chars: number } | null;
  /** 与已有条目相近（Q-286，sidecar 弹卡前查重）：照写，卡上提示核对。 */
  similarTo: { id: string; title: string } | null;
  /** 额度或查重暂时读不到（宿主不可达）。 */
  contextUnavailable: boolean;
}

function asKind(value: unknown): MemoryKind | null {
  return value === "deep" || value === "experience" ? value : null;
}

function asScope(value: unknown): MemoryCardScope | null {
  return value === "user" || value === "project" || value === MEMORY_SCOPE_THREAD ? value : null;
}

function asCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asSimilar(value: unknown): MemoryApprovalPayload["similarTo"] {
  if (!value || typeof value !== "object") return null;
  const found = value as Record<string, unknown>;
  const id = typeof found.id === "string" ? found.id : "";
  if (!id) return null;
  return { id, title: typeof found.title === "string" ? found.title.trim() : "" };
}

/** 解析 sidecar `memory_approval_display` 的展示载荷；不是记忆写入时返回 null。 */
export function parseMemoryApproval(
  toolName: string,
  input: Record<string, unknown>,
): MemoryApprovalPayload | null {
  if (toolName !== "memory" || typeof input.action !== "string") return null;
  if (!MEMORY_WRITE_ACTIONS.has(input.action) || asCount(input.text_chars) === null) return null;
  const usage =
    input.deep_usage && typeof input.deep_usage === "object"
      ? (input.deep_usage as Record<string, unknown>)
      : null;
  const entries = asCount(usage?.entries);
  const chars = asCount(usage?.chars);
  const str = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    action: input.action as MemoryApprovalPayload["action"],
    scope: asScope(input.scope),
    kind: asKind(input.kind),
    currentKind: asKind(input.current_kind),
    title: str(input.title).trim() || str(input.current_title).trim(),
    summary: str(input.summary),
    summaryTruncated: input.summary_truncated === true,
    textChars: asCount(input.text_chars) ?? 0,
    tags: Array.isArray(input.tags)
      ? input.tags.filter((tag): tag is string => typeof tag === "string")
      : [],
    deepUsage: entries !== null && chars !== null ? { entries, chars } : null,
    similarTo: asSimilar(input.similar_to),
    contextUnavailable: input.context_unavailable === true,
  };
}
