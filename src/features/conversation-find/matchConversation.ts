import type { ChatSegment } from "../../entities/chat";
import { SEARCHABLE_SEG_TYPES } from "../workspace-search/constants";
import type { ConversationFindMatch } from "./conversationFindStore";
import {
  findAllOffsets,
  foldCase,
  markdownToSearchText,
  normalizeNeedle,
  userTextToSearchText,
} from "./searchText";

const SEARCHABLE = new Set<string>(SEARCHABLE_SEG_TYPES);
const USER_SEG_TYPE = "user";

interface CachedSegment {
  content: string;
  needle: string;
  matches: ConversationFindMatch[];
}

/**
 * 按 segment 缓存的命中：流式时只有在写的那段内容变化，其它段直接复用上次结果，
 * 每个 token 不必重扫整条对话。键为 segment id。
 */
export type ConversationMatchCache = Map<string, CachedSegment>;

export function createMatchCache(): ConversationMatchCache {
  return new Map();
}

export function segmentMatches(
  segment: Pick<ChatSegment, "id" | "content" | "segType">,
  needle: string,
): ConversationFindMatch[] {
  const content = segment.content ?? "";
  const visible =
    segment.segType === USER_SEG_TYPE
      ? userTextToSearchText(content)
      : markdownToSearchText(content);
  return findAllOffsets(foldCase(visible), needle).map((start, ordinal) => ({
    segmentId: segment.id,
    ordinal,
    start,
    end: start + needle.length,
  }));
}

/** 整条对话的命中，按 segment 顺序、段内按出现顺序；大小写不敏感。 */
export function collectConversationMatches(
  segments: readonly ChatSegment[],
  query: string,
  cache?: ConversationMatchCache,
): ConversationFindMatch[] {
  const needle = normalizeNeedle(query);
  if (!needle) {
    cache?.clear();
    return [];
  }
  const out: ConversationFindMatch[] = [];
  const seen = new Set<string>();
  for (const segment of segments) {
    if (!SEARCHABLE.has(segment.segType) || !segment.content) continue;
    seen.add(segment.id);
    const cached = cache?.get(segment.id);
    if (cached && cached.content === segment.content && cached.needle === needle) {
      for (const match of cached.matches) out.push(match);
      continue;
    }
    const matches = segmentMatches(segment, needle);
    cache?.set(segment.id, { content: segment.content, needle, matches });
    for (const match of matches) out.push(match);
  }
  if (cache) {
    for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
  }
  return out;
}

/** 命中的稳定身份：段 id + 段内序号。流式追加内容后据此保住当前命中。 */
export function matchKey(match: Pick<ConversationFindMatch, "segmentId" | "ordinal">): string {
  return `${match.segmentId}#${match.ordinal}`;
}
