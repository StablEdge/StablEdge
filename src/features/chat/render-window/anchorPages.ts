import type { ChatSegment } from "../../../entities/chat/types";
import type { CMD, ContractResult } from "../../../platform/commands";

// 最多保留当前页和两页相邻内容；每页含目标及两侧各至多 24 段。切勿无限拼接到尾页。
const KEEP_WINDOWS = 3;
type HostWindow = ContractResult<typeof CMD.THREAD_ANCHOR_WINDOW>;
type Key = NonNullable<HostWindow["first"]>;
export type Direction = "before" | "after";
export type AnchorPage = Pick<
  HostWindow,
  "first" | "last" | "revision" | "beforeId" | "afterId"
> & {
  segments: ChatSegment[];
  legacyId?: string;
};

export function anchorPages(pages: AnchorPage[]) {
  // 相邻页的字节预算独立，后取到的页可能包住原窗口，不能假设数组首尾就是外边界。
  const ordered = pages.slice().sort((a, b) => {
    if (earlier(a.first, b.first)) return -1;
    return earlier(b.first, a.first) ? 1 : 0;
  });
  const head = ordered[0];
  const tail = ordered.reduce((end, page) => (earlier(end.last, page.last) ? page : end));
  const unique = new Map<string, ChatSegment>();
  // 每页本身已按 (seqNo, createdAt, ord) 排好。交叠区的首个位置保留，不能按 id 重排同键段。
  for (const page of ordered) {
    for (const row of page.segments) if (!unique.has(row.id)) unique.set(row.id, row);
  }
  return {
    pages: ordered.filter(
      (page, index) =>
        index === 0 || !ordered.slice(0, index).some((prev) => !earlier(prev.last, page.last)),
    ),
    rows: [...unique.values()],
    first: head.first,
    last: tail.last,
    before: head.beforeId,
    after: tail.afterId,
    revision: head.revision,
  };
}

export type AnchorPages = ReturnType<typeof anchorPages>;

function earlier(a: Key | null, b: Key | null): boolean {
  if (!a || !b) return false;
  if (a.seqNo !== b.seqNo) return a.seqNo < b.seqNo;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt;
  return a.ord < b.ord;
}

/** 不依据 seqNo 推算下一页。只接受紧邻 id 确实出现、边界严格推进的同快照结果。 */
export function extendAnchor(current: AnchorPages, side: Direction, page: AnchorPage) {
  if (page.revision !== current.revision) return "changed";
  const id = current[side];
  const before = side === "before";
  const advances = before ? earlier(page.first, current.first) : earlier(current.last, page.last);
  if (
    !id ||
    !advances ||
    !page.segments.some((s) => s.id === id) ||
    current.rows.some((s) => s.id === id)
  )
    return "stalled";
  const pages = before
    ? [page, ...current.pages].slice(0, KEEP_WINDOWS)
    : [...current.pages, page].slice(-KEEP_WINDOWS);
  const next = anchorPages(pages);
  if (next[side] === id) return "stalled";
  return next;
}

/** 页在前、实况最后覆盖。同序号同时间时优先保持历史邻域的真实位置。 */
export function joinAnchor(
  rows: ChatSegment[],
  tail: ChatSegment[],
  live: ChatSegment[],
): ChatSegment[] {
  const byId = new Map(rows.map((s) => [s.id, s]));
  for (const row of tail) if (!byId.has(row.id)) byId.set(row.id, row);
  for (const row of live) if (byId.has(row.id)) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => a.seqNo - b.seqNo || a.createdAt - b.createdAt);
}
