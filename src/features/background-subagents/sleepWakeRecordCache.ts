/**
 * sleep 唤醒送达记录的增量查找（0.4.5 卡顿止血）。
 *
 * 流式输出时 chatStore 每个增量都换一个新段数组；按卡片每次全量扫一遍长对话（可达数万段）会卡。两层缓存：
 * - 第 1 层按段对象缓存解析出的 `worker_id:` 行（段不可变：内容变了就是新对象，自然重新解析）；
 * - 第 2 层按对话记增量游标（上次的数组引用、长度、首段与末段身份）和已见过的唤醒 worker_id：
 *   同一数组引用直接用集合；只在末尾追加或只换了最后一段时只处理新增 / 变化的段；
 *   其余（切对话、重新加载、段数变少、首段身份变了）整条重建，重建时各段仍走第 1 层，不重新解析。
 * 同一对话的多张 sleep 卡共用一份集合，判定语义同 `hasWakeRecord`（整行 `worker_id: <id>`）。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { wakeWorkerIds } from "./sleepLineState";

interface ThreadScan {
  segments: readonly ChatSegment[];
  first: ChatSegment | undefined;
  last: ChatSegment | undefined;
  length: number;
  seen: Set<string>;
}

const NO_IDS: readonly string[] = [];
const idsBySegment = new WeakMap<ChatSegment, readonly string[]>();
const scans = new Map<string, ThreadScan>();
const counters = { visited: 0, parsed: 0 };

/** 第 1 层：一段里的唤醒 worker_id；只解析用户段，同一段对象只解析一次。 */
function segmentWakeIds(segment: ChatSegment): readonly string[] {
  if (segment.role !== "user") return NO_IDS;
  const hit = idsBySegment.get(segment);
  if (hit) return hit;
  counters.parsed += 1;
  const ids = wakeWorkerIds(segment);
  idsBySegment.set(segment, ids);
  return ids;
}

/** 从第几段开始处理；返回 0 表示整条重建（调用方先清空集合）。 */
function resumeFrom(scan: ThreadScan, segments: readonly ChatSegment[]): number {
  // 每追加一段都是新数组，引用变了不算替换；段数变少、首段或游标处的段 id 对不上才整条重建。
  if (scan.length === 0 || segments.length < scan.length) return 0;
  if (segments[0]?.id !== scan.first?.id) return 0;
  const atCursor = segments[scan.length - 1];
  if (atCursor === scan.last) return scan.length;
  if (atCursor?.id !== scan.last?.id) return 0;
  // 游标处的段被原位替换（同 id 新对象）：旧对象没贡献过 worker_id（集合不用撤回）就只重看这一段。
  return scan.last && segmentWakeIds(scan.last).length === 0 ? scan.length - 1 : 0;
}

/** 本对话已加载的段里有没有这个 sleep 的唤醒送达记录；只处理上次之后新增或变化的段。 */
export function wakeRecordSeen(
  threadId: string,
  segments: readonly ChatSegment[] | undefined,
  workerId: string,
): boolean {
  if (!threadId || !segments) return false;
  const scan = scans.get(threadId);
  if (scan && scan.segments === segments) return scan.seen.has(workerId);
  const next: ThreadScan = scan ?? {
    segments,
    first: undefined,
    last: undefined,
    length: 0,
    seen: new Set(),
  };
  const start = resumeFrom(next, segments);
  if (start === 0) next.seen = new Set();
  for (let i = start; i < segments.length; i += 1) {
    counters.visited += 1;
    for (const id of segmentWakeIds(segments[i])) next.seen.add(id);
  }
  next.segments = segments;
  next.first = segments[0];
  next.last = segments.at(-1);
  next.length = segments.length;
  scans.set(threadId, next);
  return next.seen.has(workerId);
}

/** 仅供测试：累计处理过的段数（visited）与真正解析的用户段数（parsed）。 */
export function wakeRecordCountersForTests(): Readonly<typeof counters> {
  return { ...counters };
}

/** 仅供测试：清空第 2 层缓存与计数（第 1 层是 WeakMap，随段对象回收）。 */
export function resetWakeRecordCacheForTests(): void {
  scans.clear();
  counters.visited = 0;
  counters.parsed = 0;
}
