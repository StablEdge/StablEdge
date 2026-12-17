/**
 * 去掉同一工具调用被重复写入的段。
 *
 * 0.4.5 之前子代理的受限工具（只开放部分 action 的同名外壳）每次调用会冒出两组开始 / 结果事件，
 * 子线程按到达顺序各追加一段，库里因此存了两份逐字相同的 tool_call / tool_result。
 * 老数据不迁移，读出时在这里去重：同一回合、同一类型、同一 toolCallId 且正文相同的段只留第一段。
 * 正文不同的不动（不确定是重复，宁可多显示也不吞内容）。
 */
import type { ChatSegment } from "../entities/chat/types";

const DEDUPED_SEGMENT_TYPES: ReadonlySet<string> = new Set(["tool_call", "tool_result"]);

function duplicateKey(segment: ChatSegment): string | null {
  if (!segment.toolCallId || !DEDUPED_SEGMENT_TYPES.has(segment.segType)) return null;
  return JSON.stringify([segment.turnId, segment.segType, segment.toolCallId]);
}

export function dedupeToolSegments(segments: ChatSegment[]): ChatSegment[] {
  const firstContent = new Map<string, string>();
  let dropped = false;
  const kept = segments.filter((segment) => {
    const key = duplicateKey(segment);
    if (key === null) return true;
    const seen = firstContent.get(key);
    if (seen === undefined) {
      firstContent.set(key, segment.content);
      return true;
    }
    if (seen !== segment.content) return true;
    dropped = true;
    return false;
  });
  return dropped ? kept : segments;
}

/** 子线程实况追加工具段前查重：同一调用的同类段已在，返回它的下标。 */
export function findToolSegmentIndex(
  segments: ChatSegment[],
  turnId: string,
  segType: string,
  toolCallId: string | undefined,
): number {
  if (!toolCallId || !DEDUPED_SEGMENT_TYPES.has(segType)) return -1;
  return segments.findIndex(
    (segment) =>
      segment.turnId === turnId && segment.segType === segType && segment.toolCallId === toolCallId,
  );
}
