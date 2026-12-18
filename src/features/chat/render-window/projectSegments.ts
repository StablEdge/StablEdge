import type { ChatSegment } from "../../../entities/chat/types";
import { orderedBySequence as isSortedBySeqNo } from "../../../stores/segmentFacts";
import type { ThreadRenderPageState } from "../../../stores/chatState";
import { CHAT_RENDER_PAGE_SEGMENT_LIMIT } from "./constants";
import { segmentMatchesAnchor } from "../../../entities/chat/planAnchor";

/**
 * 合并不可变历史页与完整业务状态中的尾部/搜索目标窗口。完整数组只作为来源，
 * 返回值始终受页边界约束，避免一次流式更新把全历史重新送入渲染树。
 */
export function projectRenderSegments(
  canonicalSegments: ChatSegment[],
  renderPage: ThreadRenderPageState | undefined,
  revealSegmentId?: string,
  keepAllCanonical = false,
): ChatSegment[] {
  if (keepAllCanonical) return mergeWithPage(canonicalSegments, renderPage);
  // 独立定位可能先于首屏返回；此时也要保住目标和最新实况。
  if (!renderPage && !revealSegmentId)
    return canonicalSegments.slice(-CHAT_RENDER_PAGE_SEGMENT_LIMIT);
  // 本次会话新建的对话：页没有下界也没有更早历史，内存就是全部。截尾的话被截掉的
  // 首轮开头既不在页里、也没有"加载更早"能取回，表现为第一轮完成后翻不到开头。
  if (renderPage?.minSeqNo === null && !renderPage.hasMoreBefore) {
    return mergeWithPage(canonicalSegments, renderPage);
  }
  if (canonicalSegments.length === 0) return renderPage?.segments ?? canonicalSegments;
  const revealIndex = revealSegmentId
    ? canonicalSegments.findIndex((segment) => segmentMatchesAnchor(segment, revealSegmentId))
    : -1;
  const pageFloor = renderPage?.minSeqNo ?? null;
  const tail =
    pageFloor === null
      ? canonicalSegments.slice(-CHAT_RENDER_PAGE_SEGMENT_LIMIT)
      : sliceFromSeqNo(canonicalSegments, pageFloor);
  // 定位目标只是在尾部之外补上锚点附近：尾部（流式新段）不能被锚点窗口挤掉。
  const canonicalWindow =
    revealIndex >= 0
      ? unionWithTail(revealNeighborhood(canonicalSegments, revealIndex), tail)
      : tail;
  return mergeWithPage(canonicalWindow, renderPage);
}

function revealNeighborhood(segments: ChatSegment[], revealIndex: number): ChatSegment[] {
  const half = CHAT_RENDER_PAGE_SEGMENT_LIMIT / 2;
  return segments.slice(Math.max(0, revealIndex - half), revealIndex + half);
}

/**
 * 锚点附近 ∪ 尾部，按 id 去重。两段重叠时只保留一份；中间有断档时与渲染页合并的既有
 * 语义一致（锚点窗口本就可能与页不相邻），按 seqNo 保持有序交给 mergeWithPage。
 */
function unionWithTail(neighborhood: ChatSegment[], tail: ChatSegment[]): ChatSegment[] {
  if (tail.length === 0) return neighborhood;
  const tailIds = new Set(tail.map((segment) => segment.id));
  const head = neighborhood.filter((segment) => !tailIds.has(segment.id));
  if (head.length === 0) return tail;
  const union = [...head, ...tail];
  return isSortedBySeqNo(union) ? union : union.slice().sort((a, b) => a.seqNo - b.seqNo);
}

/** `seqNo >= floor` 的段；纯文本帧沿用已验证的顺序，只二分定位尾部。 */
function sliceFromSeqNo(segments: ChatSegment[], floor: number): ChatSegment[] {
  if (!isSortedBySeqNo(segments)) return segments.filter((segment) => segment.seqNo >= floor);
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (segments[mid].seqNo < floor) low = mid + 1;
    else high = mid;
  }
  return segments.slice(low);
}

function mergeWithPage(
  canonical: ChatSegment[],
  renderPage: ThreadRenderPageState | undefined,
): ChatSegment[] {
  const pageSegments = renderPage?.segments ?? [];
  // 页里没有额外段时，合并结果就是有序的 canonical 本身：原样返回，保住引用与前缀，
  // 下游增量重建只需比较指针。
  if (pageSegments.length === 0 && isSortedBySeqNo(canonical)) return canonical;
  const merged = new Map(pageSegments.map((segment) => [segment.id, segment]));
  for (const segment of canonical) merged.set(segment.id, segment);
  return [...merged.values()].sort(
    (left, right) => left.seqNo - right.seqNo || left.createdAt - right.createdAt,
  );
}
