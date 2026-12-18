/**
 * 不可变段数组上的两个可复用事实。值不指向数组（也不指向上一版），因此不会串住旧快照。
 * 只在已知不改变排序和卡片的流式写入处传递；任意其他写入都从冷缓存开始。
 */
import type { ChatSegment } from "../entities/chat/types";

type Segments = readonly ChatSegment[];
type Order = "sorted" | "sequenceOnly" | "unsorted";
const bySequence = new WeakMap<Segments, Order>();
const cardVersions = new WeakMap<Segments, object>();

function orderOf(segments: Segments): Order {
  const cached = bySequence.get(segments);
  if (cached !== undefined) return cached;
  let order: Order = "sorted";
  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1];
    const curr = segments[i];
    if (prev.seqNo > curr.seqNo) {
      order = "unsorted";
      break;
    }
    if (prev.seqNo === curr.seqNo && prev.createdAt > curr.createdAt) order = "sequenceOnly";
  }
  bySequence.set(segments, order);
  return order;
}

export function orderedBySequence(segments: Segments): boolean {
  return orderOf(segments) !== "unsorted";
}

export function orderedForStorage(segments: Segments): boolean {
  return orderOf(segments) === "sorted";
}

/** 只标识审批和提问，不能用来判断其它内容有没有变化。 */
export function cardVersion(segments: Segments): object {
  let key = cardVersions.get(segments);
  if (!key) {
    key = {};
    cardVersions.set(segments, key);
  }
  return key;
}

/** 只改写非卡片段的内容、或在末尾追加更大 seqNo 的非卡片段。 */
export function inheritStreamFacts(previous: Segments, next: ChatSegment[]): ChatSegment[] {
  const order = bySequence.get(previous);
  if (order !== undefined) bySequence.set(next, order);
  const version = cardVersions.get(previous);
  if (version) cardVersions.set(next, version);
  return next;
}
