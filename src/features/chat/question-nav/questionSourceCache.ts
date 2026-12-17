/**
 * 已加载段 → 问题来源的增量收集（0.4.5 止血 c）。
 *
 * 流式输出时段列表每个增量都换一个新数组，旧做法每次把所有用户段重新解析一遍
 * （来信 metadata、子代理送达正文），还每次产出新 Map 让下游 memo 跟着重算。这里：
 * - 按段对象缓存解析结果（段不可变：内容变了就是新对象，自然重新解析）；
 * - 只有用户段进缓存，助手 / 工具段一个比较就跳过；
 * - 结果与上一次逐项相同时原样返回上一次的 Map，引用不变。
 *
 * 语义与 {@link collectQuestionSources} 完全一致（按 turnId 取第一段，靠前的列表优先）。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import {
  USER_SEG_TYPE,
  sameSource,
  sourceFromSegment,
  type QuestionSourceInfo,
} from "./questionSource";

/** 用户段 → 解析结果（null = 普通提问）。段对象被丢弃后条目随之回收。 */
const parsedBySegment = new WeakMap<ChatSegment, QuestionSourceInfo | null>();

function cachedSourceFromSegment(segment: ChatSegment): QuestionSourceInfo | null {
  if (segment.segType !== USER_SEG_TYPE) return null;
  const hit = parsedBySegment.get(segment);
  if (hit !== undefined) return hit;
  const info = sourceFromSegment(segment);
  parsedBySegment.set(segment, info);
  return info;
}

function sameSources(
  a: ReadonlyMap<string, QuestionSourceInfo>,
  b: ReadonlyMap<string, QuestionSourceInfo>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [turnId, info] of a) {
    const other = b.get(turnId);
    if (!other || (other !== info && !sameSource(other, info))) return false;
  }
  return true;
}

/**
 * 各段列表里非普通用户段的来源，按 turnId 索引；与 `previous` 逐项相同时返回 `previous`
 * 本身（同一引用），下游 memo 不必重算。
 */
export function collectQuestionSourcesCached(
  lists: ReadonlyArray<readonly ChatSegment[] | undefined>,
  previous: ReadonlyMap<string, QuestionSourceInfo> | null,
): ReadonlyMap<string, QuestionSourceInfo> {
  const out = new Map<string, QuestionSourceInfo>();
  for (const list of lists) {
    for (const segment of list ?? []) {
      if (out.has(segment.turnId)) continue;
      const info = cachedSourceFromSegment(segment);
      if (info) out.set(segment.turnId, info);
    }
  }
  return previous && sameSources(out, previous) ? previous : out;
}
