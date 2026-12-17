import { MessageCircle, type LucideIcon } from "../../shared/ui/icons";
import type { ChatSegment, UiChatMode } from "../../entities/chat/types";
import type { ChatState } from "../../stores/chatState";
import { UI_MODE_COMPLEX } from "../../entities/chat/modeTiers";
import { CHAT_MODE_ICONS } from "./chatModeIcons";

/** 算作「用过工具」的段：工具调用、工具结果与工具授权卡。 */
const TOOL_SEGMENT_TYPES: ReadonlySet<string> = new Set([
  "tool_call",
  "tool_result",
  "tool_permission",
]);

interface SegmentScan {
  tool: boolean;
  reply: boolean;
}

/** 按段数组引用缓存：流式时只有被写入的那条对话换引用，其他标签不必重扫。 */
const scanCache = new WeakMap<readonly ChatSegment[], SegmentScan>();

function scanSegments(segments: readonly ChatSegment[]): SegmentScan {
  const cached = scanCache.get(segments);
  if (cached) return cached;
  const scan: SegmentScan = { tool: false, reply: false };
  for (const segment of segments) {
    if (segment.role === "tool" || TOOL_SEGMENT_TYPES.has(segment.segType)) {
      scan.tool = true;
      break;
    }
    if (segment.role === "assistant") scan.reply = true;
  }
  scanCache.set(segments, scan);
  return scan;
}

type ToolUseState = Pick<
  ChatState,
  "segmentsByThread" | "renderPagesByThread" | "hydratedRevisionByThread"
>;

/**
 * 整条对话里是否用过工具（出现过任一工具段）。
 *
 * 判断不了时按「用过」处理，保持模式图标：store 里没有这条对话的任何段（标签恢复后尚未加载）、
 * 只加载了尾页且更早还有段、或还没有任何回复。只有已加载的段完整、有回复且确认没有工具段时
 * 才返回 false。
 */
export function threadHasToolUse(state: ToolUseState, threadId: string): boolean {
  const full = state.segmentsByThread[threadId];
  const page = state.renderPagesByThread[threadId];
  if (!full && !page) return true;
  const fullScan = full ? scanSegments(full) : undefined;
  const pageScan = page ? scanSegments(page.segments) : undefined;
  if (fullScan?.tool || pageScan?.tool) return true;
  if (!fullScan?.reply && !pageScan?.reply) return true;
  const fullyKnown = Boolean(full) && (threadId in state.hydratedRevisionByThread || !page);
  return fullyKnown ? false : Boolean(page?.hasMoreBefore);
}

/** 标签页上的模式图标：Agent Lite / Complex 整条对话没用过工具时显示聊天气泡。 */
export function resolveTabModeIcon(mode: UiChatMode, hasToolUse: boolean): LucideIcon {
  if (!hasToolUse && (mode === "agent" || mode === UI_MODE_COMPLEX)) return MessageCircle;
  return CHAT_MODE_ICONS[mode];
}

const KEY_SEPARATOR = "\n";

/** `ids` 里确认没用过工具的对话拼成的字符串（selector 用：值相等即不重渲）。 */
export function selectNoToolUseKey(state: ToolUseState, ids: readonly string[]): string {
  return ids.filter((id) => !threadHasToolUse(state, id)).join(KEY_SEPARATOR);
}

export function parseNoToolUseKey(key: string): Set<string> {
  return new Set(key ? key.split(KEY_SEPARATOR) : []);
}
