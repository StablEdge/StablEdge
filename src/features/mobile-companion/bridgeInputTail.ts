/**
 * 宿主投影输入瘦身（手机对话明细分批加载稿 §6，7 秒崩溃的止血点）：
 *
 * - 每条对话只给最后 {@link HOST_INPUT_TAIL_SEGMENTS} 段，外加尾巴外仍在等待的审批 / 提问段
 *   （`needOf` 口径）；刚处理掉的那几段再带 {@link RESOLVED_CARRY_MS}，宿主合并推送时还认得出是
 *   批准、拒绝还是答了（`need.closed` 的 resolution）。更早的历史由宿主直接读库。
 * - 段落没变的对话（store 里还是上次送出去的那个段数组）不带段落，只把 id 列进
 *   `segments_unchanged`，宿主沿用手里的上一份（window_input.rs）。
 */
import type { ChatSegment, Thread } from "../../entities/chat/types";
import { needOf } from "./snapshot";
import { cardPositions } from "./cardSegments";

/** 每条对话最多带的末尾段数：够算快照、整窗消息（40 条）与增量。 */
export const HOST_INPUT_TAIL_SEGMENTS = 120;
/** 尾巴外刚处理掉的审批 / 提问段再带多久：宿主 500ms 合并推送，留足余量。 */
export const RESOLVED_CARRY_MS = 5000;
/** 宿主发送记录只保存身份标记，不持有整条对话或尾段。 */
const identities = new WeakMap<object, object>();
function identity(value: object): object {
  let token = identities.get(value);
  if (!token) {
    token = {};
    identities.set(value, token);
  }
  return token;
}

type Segments = readonly ChatSegment[];
type ThreadRef = Pick<Thread, "id" | "title">;

/** 尾巴外带上的段：段 id → 处理掉的时刻（还在等待为 `null`）。 */
export type ExtraSegments = ReadonlyMap<string, number | null>;

/** 宿主收下的段落：原数组与末段的弱身份标记、长度，以及尾巴外带上的段。 */
export type SentSegments = {
  source: object;
  length: number;
  last: object | undefined;
  extra: ExtraSegments;
};

/** 宿主已收下的各对话段落（对话 id → 记录）。 */
export type SentThreads = ReadonlyMap<string, SentSegments>;

const NO_EXTRA: ExtraSegments = new Map();

/** store 里的段数组和宿主收下的那份是不是同一份（store 不可变更新，变了就是新数组）。 */
export function unchangedSince(sent: SentSegments | undefined, source: Segments): boolean {
  if (!sent) return false;
  const last = source.at(-1);
  return (
    sent.source === identity(source) &&
    sent.length === source.length &&
    sent.last === (last && identity(last))
  );
}

function isPending(segment: ChatSegment, thread: ThreadRef): boolean {
  return needOf(segment, thread) !== null;
}

/**
 * 要送的段：尾巴 + 尾巴外仍在等待的 + `carry` 里刚处理掉、还没过 {@link RESOLVED_CARRY_MS} 的，保持原顺序。
 * `extra` 记下这次尾巴外带上的段，下一次作为 `carry` 传回。
 */
export function tailSegments(
  segments: Segments,
  thread: ThreadRef,
  carry: ExtraSegments = NO_EXTRA,
  now: number = Date.now(),
): { segments: ChatSegment[]; extra: ExtraSegments } {
  const start = segments.length - HOST_INPUT_TAIL_SEGMENTS;
  if (start <= 0) return { segments: [...segments], extra: NO_EXTRA };
  const extra = new Map<string, number | null>();
  const picked: ChatSegment[] = [];
  for (const index of cardPositions(segments)) {
    if (index >= start) break;
    const segment = segments[index];
    if (isPending(segment, thread)) {
      extra.set(segment.id, null);
      picked.push(segment);
      continue;
    }
    if (!carry.has(segment.id)) continue;
    const resolvedAt = carry.get(segment.id) ?? now;
    if (now - resolvedAt >= RESOLVED_CARRY_MS) continue;
    extra.set(segment.id, resolvedAt);
    picked.push(segment);
  }
  return { segments: picked.concat(segments.slice(start)), extra };
}

/** 记下这次送出的一条对话段落。 */
export function sentRecord(source: Segments, extra: ExtraSegments): SentSegments {
  const last = source.at(-1);
  return { source: identity(source), length: source.length, last: last && identity(last), extra };
}
