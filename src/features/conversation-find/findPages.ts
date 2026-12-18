import type { ChatSegment } from "../../entities/chat/types";
import { CMD, type ContractResult } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { isCurrentAccountScopeGeneration } from "../../platform/accountScope";
import { readThreadChunks } from "../../stores/readThreadChunks";
import { normalizeParsedSegments } from "../../stores/historyLegacy";
import { SEARCHABLE_SEG_TYPES } from "../workspace-search/constants";
import { segmentMatches } from "./matchConversation";
import { normalizeNeedle } from "./searchText";
import type { ConversationFindMatch } from "./conversationFindStore";

type Page = ContractResult<typeof CMD.THREAD_FIND_PAGE>;
type Row = Pick<ChatSegment, "id" | "seqNo" | "createdAt" | "segType" | "content">;
type Hit = { seqNo: number; createdAt: number; match: ConversationFindMatch };
const RETRIES = 1;
const INVALID = "THREAD_FIND_PAGE_INVALID";

/** 仅旧格式数组需要整轮规范化（旧消息可能扩展为多段）；不写 store、基线或保存门禁。 */
export async function legacyView(threadId: string, generation: number, active: () => boolean) {
  const snapshot = await readThreadChunks(threadId, generation, active);
  if (!snapshot || !active()) return null;
  return { ...normalizeParsedSegments(threadId, snapshot.rows), revision: snapshot.revision };
}

function collect(
  rows: readonly Row[],
  needle: string,
  hits: Hit[],
  types: readonly string[],
  revision?: number,
) {
  for (const row of rows) {
    if (!types.includes(row.segType) || !row.content) continue;
    if (!row.id || !Number.isFinite(row.seqNo) || typeof row.content !== "string")
      throw new Error(INVALID);
    for (const match of segmentMatches(row, needle)) {
      hits.push({
        seqNo: row.seqNo,
        createdAt: row.createdAt ?? 0,
        match: revision === undefined ? match : { ...match, revision },
      });
    }
  }
}

/** 未落盘的实况按段 id 覆盖库内命中，包括把原来命中的文字删空。 */
export function mergeFindHits(hits: Hit[], live: readonly ChatSegment[], query: string) {
  const ids = new Set(live.map((segment) => segment.id));
  const merged = ids.size ? hits.filter(({ match }) => !ids.has(match.segmentId)) : hits.slice();
  collect(live, normalizeNeedle(query), merged, SEARCHABLE_SEG_TYPES);
  return merged
    .sort((a, b) => a.seqNo - b.seqNo || a.createdAt - b.createdAt)
    .map((hit) => hit.match);
}

async function scan(threadId: string, generation: number, needle: string, current: () => boolean) {
  const hits: Hit[] = [];
  let afterOrd: number | null = null;
  let revision: number | undefined;
  let types: readonly string[] = SEARCHABLE_SEG_TYPES;
  do {
    if (!current()) return null;
    const page: Page = await invokeCmd(CMD.THREAD_FIND_PAGE, { threadId, afterOrd });
    if (!current()) return null;
    if (!Number.isSafeInteger(page.revision) || page.revision < 0) throw new Error(INVALID);
    if (afterOrd === null) {
      types = page.searchableTypes;
      if (!types.length) throw new Error(INVALID);
    }
    if (revision !== undefined && revision !== page.revision) return "changed";
    revision = page.revision;
    if (page.legacy) {
      const view = await legacyView(threadId, generation, current);
      if (!view) return null;
      if (view.revision !== revision) return "changed";
      hits.length = 0;
      collect(view.segments, needle, hits, types, revision);
      return hits;
    }
    const next = page.nextOrd;
    if (next !== null && (!Number.isSafeInteger(next) || next <= (afterOrd ?? -1))) {
      throw new Error(INVALID);
    }
    if (typeof page.rowsJson !== "string") throw new Error(INVALID);
    const rows: Row[] = JSON.parse(page.rowsJson);
    if (!Array.isArray(rows)) throw new Error(INVALID);
    collect(rows, needle, hits, types, revision);
    afterOrd = next;
  } while (afterOrd !== null);
  return hits;
}

export async function findPages(
  threadId: string,
  generation: number,
  query: string,
  active: () => boolean,
) {
  const current = () => active() && isCurrentAccountScopeGeneration(generation);
  const needle = normalizeNeedle(query);
  if (!needle) return [];
  for (let i = 0; i <= RETRIES; i++) {
    const hits = await scan(threadId, generation, needle, current);
    if (!current()) return null;
    if (hits !== "changed") return hits;
  }
  throw new Error("THREAD_FIND_REVISION_CHANGED");
}
