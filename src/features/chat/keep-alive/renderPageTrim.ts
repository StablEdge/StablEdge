/**
 * 渲染页回收：向上翻页（loadEarlier）和跳转定位（loadAround）加载的页只合并不收缩，关掉标签
 * 也不清。这里在没人看的时候把它收回来：
 * - 裁回尾页：没有视图占用、不在流式、没在加载更早的对话，页里超过一页的部分裁掉，只留最后
 *   `CHAT_RENDER_PAGE_SEGMENT_LIMIT` 段（且不超过 `CHAT_RENDER_PAGE_MAX_BYTES`）。下界和
 *   「还有更早」跟着改，再打开往上翻照常从库里取。
 * - 限量：没在任何一栏打开、没有视图占用、不在流式、没有全量段的对话，按最近查看只留
 *   `CHAT_RENDER_PAGES_CLOSED_KEEP` 份渲染页，其余删掉；再打开时切换对话会重新取尾页。
 *
 * 只动渲染缓存，不碰全量段和保存放行；全量段的释放仍由 `releaseThreadHistory` 判断。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import type { ChatState, ThreadRenderPageState } from "../../../stores/chatState";
import { useChatStore } from "../../../stores/chatStore";
import {
  CHAT_RENDER_PAGE_MAX_BYTES,
  CHAT_RENDER_PAGE_SEGMENT_LIMIT,
  CHAT_RENDER_PAGES_CLOSED_KEEP,
} from "../render-window/constants";

/** 最近一次被视图占用的先后（越大越近）；没被看过的算最旧。 */
const viewedAt = new Map<string, number>();
let viewTick = 0;

export function touchRenderPage(threadId: string): void {
  viewTick += 1;
  viewedAt.set(threadId, viewTick);
}

/** 从末尾往前取，最多一页的段数和字节数；至少留一段。 */
function tailSegments(segments: ChatSegment[]): ChatSegment[] {
  let bytes = 0;
  let start = segments.length;
  while (start > 0 && segments.length - start < CHAT_RENDER_PAGE_SEGMENT_LIMIT) {
    bytes += JSON.stringify(segments[start - 1]).length;
    if (bytes > CHAT_RENDER_PAGE_MAX_BYTES && start < segments.length) break;
    start -= 1;
  }
  return segments.slice(start);
}

export function trimPageToTail(page: ThreadRenderPageState): ThreadRenderPageState {
  if (page.loadingEarlier || page.segments.length <= CHAT_RENDER_PAGE_SEGMENT_LIMIT) return page;
  const segments = tailSegments(page.segments);
  if (segments.length === page.segments.length) return page;
  return { ...page, segments, minSeqNo: segments[0].seqNo, hasMoreBefore: true };
}

function openThreadIds(state: ChatState): Set<string> {
  const open = new Set(state.openTabIds);
  if (state.activeThreadId) open.add(state.activeThreadId);
  for (const group of state.chatGroups ?? []) {
    for (const id of group.tabIds) open.add(id);
    if (group.activeId) open.add(group.activeId);
  }
  return open;
}

type ReclaimedPages = Pick<ChatState, "renderPagesByThread"> &
  Partial<Pick<ChatState, "messageLoadStatusByThread">>;

/** 算出回收后的渲染页与加载状态；没有变化时返回 null。 */
export function reclaimRenderPages(
  state: ChatState,
  isManaged: (threadId: string) => boolean,
): ReclaimedPages | null {
  const open = openThreadIds(state);
  const idle = (threadId: string) => !isManaged(threadId) && !state.streamingByThread[threadId];
  const next: ChatState["renderPagesByThread"] = {};
  let changed = false;
  const closed: string[] = [];
  for (const [threadId, page] of Object.entries(state.renderPagesByThread)) {
    const trimmed = idle(threadId) ? trimPageToTail(page) : page;
    changed ||= trimmed !== page;
    next[threadId] = trimmed;
    if (idle(threadId) && !open.has(threadId) && !state.segmentsByThread[threadId]) {
      closed.push(threadId);
    }
  }
  closed.sort((left, right) => (viewedAt.get(right) ?? 0) - (viewedAt.get(left) ?? 0));
  const dropped = closed.slice(CHAT_RENDER_PAGES_CLOSED_KEEP);
  if (dropped.length === 0) return changed ? { renderPagesByThread: next } : null;
  // 页删了，加载状态一并清掉：留着 loaded 会被当成「已加载」而不再重取尾页。
  const messageLoadStatusByThread = { ...state.messageLoadStatusByThread };
  for (const threadId of dropped) {
    delete next[threadId];
    delete messageLoadStatusByThread[threadId];
    viewedAt.delete(threadId);
  }
  return { renderPagesByThread: next, messageLoadStatusByThread };
}

/** 回收一遍渲染页；只在有变化时写 store。 */
export function reclaimIdleRenderPages(isManaged: (threadId: string) => boolean): void {
  useChatStore.setState((state) => reclaimRenderPages(state, isManaged) ?? state);
}

/**
 * 删掉指定对话的渲染页（不受 `CHAT_RENDER_PAGES_CLOSED_KEEP` 限量），条件与限量回收相同：
 * 没在任何一栏打开、没有视图占用、不在流式、没有全量段。再打开时切换对话会重新取尾页。
 */
export function dropRenderPages(
  threadIds: readonly string[],
  isManaged: (threadId: string) => boolean,
): void {
  useChatStore.setState((state) => {
    const open = openThreadIds(state);
    const dropped = threadIds.filter(
      (id) =>
        state.renderPagesByThread[id] !== undefined &&
        !open.has(id) &&
        !isManaged(id) &&
        !state.streamingByThread[id] &&
        !state.segmentsByThread[id],
    );
    if (dropped.length === 0) return {};
    const renderPagesByThread = { ...state.renderPagesByThread };
    const messageLoadStatusByThread = { ...state.messageLoadStatusByThread };
    for (const id of dropped) {
      delete renderPagesByThread[id];
      delete messageLoadStatusByThread[id];
      viewedAt.delete(id);
    }
    return { renderPagesByThread, messageLoadStatusByThread };
  });
}

/** 仅测试用。 */
export function resetRenderPageTrimForTest(): void {
  viewedAt.clear();
  viewTick = 0;
}
