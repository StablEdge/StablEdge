/**
 * 完整历史读回时，实况可能已经从空数组开始编号。createSegment 生成的 seg-线程-序号
 * 只在同一份历史里唯一，不能因为实况第一段与几个月前的第一段同名就覆盖或丢掉其中一段。
 */
import type { ChatSegment } from "../entities/chat/types";
import { getNextSeqNo } from "./renderTurnsSegments";

type Source = "thread" | "subagent";

function sequenceId(segment: ChatSegment, seqNo: number): string {
  return `seg-${segment.threadId}-${seqNo}`;
}

/** 只索引实况尾巴。常见的纯追加不必给整条历史建 Map 或重新排序。 */
export function mergeHydrationTail(
  history: ChatSegment[],
  current: ChatSegment[],
  source: Source,
): { segments: ChatSegment[]; unsaved: boolean } {
  if (!current.length) return { segments: history, unsaved: false };
  const live = new Map<string, ChatSegment>();
  const taskTurns = new Set<string>();
  for (const segment of current) {
    live.set(segment.id, segment);
    if (source === "subagent" && segment.role === "user") taskTurns.add(segment.turnId);
  }

  let result: ChatSegment[] | undefined;
  let reorder = false;
  let resequence = source === "subagent";
  for (let index = 0; index < history.length; index += 1) {
    const stored = history[index];
    if (stored.role === "user") taskTurns.delete(stored.turnId);
    const segment = live.get(stored.id);
    if (!segment) continue;
    if (segment.turnId !== stored.turnId && segment.id === sequenceId(segment, segment.seqNo)) {
      resequence = true;
      continue;
    }
    live.delete(stored.id);
    // 子线程重放的旧段仍以库为准。主线程同一段可能有未写盘的修改，以内存为准。
    if (source === "subagent" || stored === segment) continue;
    if (JSON.stringify(stored) === JSON.stringify(segment)) continue;
    result ??= history.slice();
    result[index] = segment;
    if (stored.seqNo !== segment.seqNo || stored.createdAt !== segment.createdAt) reorder = true;
  }

  let next = resequence ? getNextSeqNo(result ?? history) : 0;
  const renamed = new Set<string>();
  for (const segment of live.values()) {
    // 释放后重放相同的 task / 插话，不再追加第二份。
    if (source === "subagent" && segment.role === "user" && !taskTurns.has(segment.turnId))
      continue;
    const seqNo = resequence ? next++ : segment.seqNo;
    // 整个尾巴一起移位，不能只改撞号的第一个段，否则它的新 id 会和第二个段重合。
    const moved = seqNo !== segment.seqNo;
    const id =
      moved && segment.id === sequenceId(segment, segment.seqNo)
        ? sequenceId(segment, seqNo)
        : segment.id;
    if (id !== segment.id) renamed.add(id);
    result ??= history.slice();
    const tail = result.at(-1);
    if (tail && tail.seqNo >= seqNo) reorder = true;
    result.push(moved ? { ...segment, id, seqNo } : segment);
  }
  if (!result) return { segments: history, unsaved: false };
  // 非标准旧库可能已有错位的编号，不能放行一个会用同名段互相覆盖的快照。
  if (renamed.size) {
    const seen = new Set<string>();
    for (const segment of result) {
      if (!renamed.has(segment.id)) continue;
      if (seen.has(segment.id)) throw new Error("THREAD_HYDRATION_INCOMPLETE");
      seen.add(segment.id);
    }
  }
  if (reorder) result.sort((a, b) => a.seqNo - b.seqNo || a.createdAt - b.createdAt);
  return { segments: result, unsaved: true };
}
