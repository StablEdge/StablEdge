import type { ChatSegment } from "../../entities/chat/types";
import {
  CHAT_RENDER_PAGE_MAX_BYTES,
  CHAT_RENDER_PAGE_SEGMENT_LIMIT,
} from "../../features/chat/render-window/constants";
import { parseThreadMessagesPage } from "../../features/chat/render-window/pageContract";
import { chatTrace } from "../../features/chat/render-window/trace";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import type { ChatState } from "../chatState";
import { hasPendingThreadSave } from "../chatPersistence";
import { dropThreadSaveBaseline, matchesSavedHistory } from "../chatSaveBaseline";
import {
  getThreadHydratedRevision,
  isThreadHydrated,
  revokeThreadHydration,
} from "../chatHydrationGate";
import { normalizeSettledSegments } from "../loadedTurnSettle";
import type { ChatGet, ChatSet } from "./actionTypes";
import { hydrateAuxiliaryState } from "./threadAuxiliaryHydration";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";

const initialLoads = new Map<string, Promise<void>>();
const earlierLoads = new Map<string, Promise<void>>();
const aroundLoads = new Map<string, Promise<void>>();

export function scopedLoadKey(threadId: string, generation: number): string {
  return `${generation}:${threadId}`;
}

/** 完整水合的在途请求由 `threadHydrateAction` 自己管，见 `resetThreadHydrationFlights`。 */
export function resetThreadLoadFlights(): void {
  initialLoads.clear();
  earlierLoads.clear();
  aroundLoads.clear();
}

/** 按 id 合并，后面的组覆盖前面的组，结果按 seqNo 排序。 */
export function mergeSegments(...groups: ChatSegment[][]): ChatSegment[] {
  const byId = new Map<string, ChatSegment>();
  for (const group of groups) for (const segment of group) byId.set(segment.id, segment);
  return [...byId.values()].sort(
    (left, right) => left.seqNo - right.seqNo || left.createdAt - right.createdAt,
  );
}

/** 已水合线程自己落盘会推进库内 revision；页的 revision 等于门禁记录的那次即不是外部改动。 */
function isOwnRevision(threadId: string, revision: number): boolean {
  return isThreadHydrated(threadId) && getThreadHydratedRevision(threadId) === revision;
}

function minDefined(...values: Array<number | null | undefined>): number | null {
  const defined = values.filter((value): value is number => typeof value === "number");
  return defined.length > 0 ? Math.min(...defined) : null;
}

function maxDefined(...values: Array<number | null | undefined>): number | null {
  const defined = values.filter((value): value is number => typeof value === "number");
  return defined.length > 0 ? Math.max(...defined) : null;
}

/** 导航跨页跳转时补齐缺口用的放大倍数：减少 IPC 往返，但仍受字节软上限约束。 */
const GAP_FILL_PAGE_SCALE = 4;
/** 单次跳转最多补齐的页数，防止异常数据导致无限循环。 */
const GAP_FILL_MAX_PAGES = 64;

export async function loadPage(threadId: string, beforeSeqNo?: number, scale = 1) {
  const response = await invokeCmd(CMD.THREAD_MESSAGES_LOAD_PAGE, {
    request: {
      threadId,
      beforeSeqNo: beforeSeqNo ?? null,
      limit: CHAT_RENDER_PAGE_SEGMENT_LIMIT * scale,
      maxBytes: CHAT_RENDER_PAGE_MAX_BYTES * scale,
    },
  });
  const page = parseThreadMessagesPage(response);
  const { segments } = normalizeSettledSegments(threadId, page.segmentsJson);
  return { ...page, segments };
}

export function createLoadMessages(set: ChatSet, get: ChatGet): ChatState["loadMessages"] {
  const load = async (threadId: string, generation: number): Promise<void> => {
    // 子代理流挂在父线程，不能只查 streamingByThread 判断子线程是否仍在写入。
    // 实况和未落盘的修改只在内存里，加载尾页时要同时保留正文与持久化授权。
    const previous = get().renderPagesByThread[threadId];
    const live = get().segmentsByThread[threadId];
    const revision = getThreadHydratedRevision(threadId);
    const keepMemory =
      (live &&
        (live.length || isThreadHydrated(threadId)) &&
        (typeof revision !== "number" || !matchesSavedHistory(threadId, live, revision))) ||
      Boolean(get().subagentTabs?.[threadId]) ||
      Boolean(get().streamingByThread[threadId]) ||
      hasPendingThreadSave(threadId);
    if (!keepMemory) {
      revokeThreadHydration(threadId, generation);
      // 基线也持有全量段引用，和写入授权一并撤掉。
      dropThreadSaveBaseline(threadId);
    }
    set((state) => {
      const hydratedRevisionByThread = { ...state.hydratedRevisionByThread };
      if (!keepMemory) delete hydratedRevisionByThread[threadId];
      const segmentsByThread = { ...state.segmentsByThread };
      if (!keepMemory) delete segmentsByThread[threadId];
      return {
        hydratedRevisionByThread,
        segmentsByThread,
        messageLoadStatusByThread: { ...state.messageLoadStatusByThread, [threadId]: "loading" },
      };
    });
    try {
      const page = await loadPage(threadId);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set((state) => {
        if (state.messageLoadStatusByThread[threadId] !== "loading") return state;
        const latest = state.renderPagesByThread[threadId];
        const loaded = { ...state.messageLoadStatusByThread, [threadId]: "loaded" as const };
        // 冷启动尾页晚于用户导航返回时，绝不把已补齐的窗口缩回尾页。
        if (latest !== previous && latest && latest.revision >= page.revision) {
          return { messageLoadStatusByThread: loaded };
        }
        if (state.streamingByThread[threadId]) {
          if (!latest) return { messageLoadStatusByThread: loaded };
          const current = { ...latest, revision: page.revision, loadingEarlier: false };
          return {
            renderPagesByThread: { ...state.renderPagesByThread, [threadId]: current },
            messageLoadStatusByThread: loaded,
          };
        }
        return {
          renderPagesByThread: {
            ...state.renderPagesByThread,
            [threadId]: {
              segments: page.segments,
              hasMoreBefore: page.hasMore,
              minSeqNo: page.minSeqNo,
              maxSeqNo: page.maxSeqNo,
              totalCount: page.totalCount,
              revision: page.revision,
              loadingEarlier: false,
            },
          },
          messageLoadStatusByThread: loaded,
        };
      });
      await hydrateAuxiliaryState(set, get, threadId, generation);
    } catch (error) {
      logger.warn("loadMessages failed:", error);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      if (get().messageLoadStatusByThread[threadId] !== "loading") return;
      set((state) => ({
        messageLoadStatusByThread: { ...state.messageLoadStatusByThread, [threadId]: "failed" },
      }));
    }
  };
  return (threadId) => {
    const generation = currentAccountScopeGeneration();
    const loadKey = scopedLoadKey(threadId, generation);
    const existing = initialLoads.get(loadKey);
    if (existing) return existing;
    const pending = load(threadId, generation).finally(() => {
      if (initialLoads.get(loadKey) === pending) initialLoads.delete(loadKey);
    });
    initialLoads.set(loadKey, pending);
    return pending;
  };
}

export function createLoadEarlierMessages(
  set: ChatSet,
  get: ChatGet,
): ChatState["loadEarlierMessages"] {
  return (threadId) => {
    const generation = currentAccountScopeGeneration();
    const loadKey = scopedLoadKey(threadId, generation);
    const existing = earlierLoads.get(loadKey);
    if (existing) return existing;
    const pending = (async () => {
      const current = get().renderPagesByThread[threadId];
      if (!current?.hasMoreBefore || current.loadingEarlier || current.minSeqNo === null) return;
      const loading = { ...current, loadingEarlier: true };
      set((state) => ({
        renderPagesByThread: { ...state.renderPagesByThread, [threadId]: loading },
      }));
      try {
        const page = await loadPage(threadId, current.minSeqNo);
        if (!isCurrentAccountScopeGeneration(generation)) return;
        if (get().renderPagesByThread[threadId] !== loading) return;
        chatTrace("page.earlier", {
          threadId,
          cursor: current.minSeqNo,
          minSeqNo: page.minSeqNo,
          segments: page.segments.length,
          hasMore: page.hasMore,
        });
        if (page.revision !== current.revision && !isOwnRevision(threadId, page.revision)) {
          logger.warn("[chat] render page revision changed; reloading tail", { threadId });
          await get().loadMessages(threadId);
          // 重载失败或被在途首屏合并时，只恢复自己设置的翻页标记。
          if (
            isCurrentAccountScopeGeneration(generation) &&
            get().renderPagesByThread[threadId] === loading
          ) {
            set((s) => ({
              renderPagesByThread: { ...s.renderPagesByThread, [threadId]: current },
            }));
          }
          return;
        }
        set((state) => {
          const latest = state.renderPagesByThread[threadId];
          if (!latest) return {};
          return {
            renderPagesByThread: {
              ...state.renderPagesByThread,
              [threadId]: {
                ...latest,
                segments: mergeSegments(page.segments, latest.segments),
                hasMoreBefore: page.hasMore,
                minSeqNo: page.minSeqNo ?? latest.minSeqNo,
                revision: page.revision,
                loadingEarlier: false,
              },
            },
          };
        });
      } catch (error) {
        if (!isCurrentAccountScopeGeneration(generation)) return;
        if (get().renderPagesByThread[threadId] !== loading) return;
        logger.warn("loadEarlierMessages failed:", error);
        set((state) => {
          const latest = state.renderPagesByThread[threadId];
          if (!latest) return {};
          const restored = { ...latest, loadingEarlier: false };
          return { renderPagesByThread: { ...state.renderPagesByThread, [threadId]: restored } };
        });
        throw error;
      }
    })().finally(() => {
      if (earlierLoads.get(loadKey) === pending) earlierLoads.delete(loadKey);
    });
    earlierLoads.set(loadKey, pending);
    return pending;
  };
}

/**
 * 从当前渲染页的最早位置持续向前补页，直到覆盖 `targetSeqNo`。
 * 渲染页必须保持连续：只补目标所在的一页会让中间缺口被当成相邻轮次渲染。
 * 同一 thread 的请求串行执行，后到的请求会复用前一次已补齐的部分。
 */
export function createLoadMessagesAround(
  set: ChatSet,
  get: ChatGet,
): ChatState["loadMessagesAround"] {
  const run = async (threadId: string, targetSeqNo: number, generation: number) => {
    for (let step = 0; step < GAP_FILL_MAX_PAGES; step += 1) {
      const current = get().renderPagesByThread[threadId];
      if (current && current.minSeqNo !== null && current.minSeqNo <= targetSeqNo) return;
      if (current && !current.hasMoreBefore) return;
      const cursor = current?.minSeqNo ?? undefined;
      const page = await loadPage(threadId, cursor, GAP_FILL_PAGE_SCALE);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      // 上滚或重载先完成时，以新游标重算；不合并跨版本、跨间隙的页。
      if (get().renderPagesByThread[threadId] !== current) continue;
      chatTrace("page.around", {
        threadId,
        targetSeqNo,
        cursor,
        minSeqNo: page.minSeqNo,
        segments: page.segments.length,
        hasMore: page.hasMore,
        step,
      });
      if (
        current &&
        page.revision !== current.revision &&
        !isOwnRevision(threadId, page.revision)
      ) {
        logger.warn("[chat] render page revision changed during gap fill; reloading tail", {
          threadId,
          expected: current.revision,
          actual: page.revision,
        });
        await get().loadMessages(threadId);
        throw new Error("THREAD_RENDER_PAGE_REVISION_CHANGED");
      }
      set((state) => {
        const latest = state.renderPagesByThread[threadId];
        return {
          renderPagesByThread: {
            ...state.renderPagesByThread,
            [threadId]: {
              segments: mergeSegments(page.segments, latest?.segments ?? []),
              hasMoreBefore: page.hasMore,
              minSeqNo: minDefined(page.minSeqNo, latest?.minSeqNo),
              maxSeqNo: maxDefined(page.maxSeqNo, latest?.maxSeqNo),
              totalCount: page.totalCount,
              revision: page.revision,
              loadingEarlier: false,
            },
          },
        };
      });
      if (!page.hasMore) return;
    }
    throw new Error("THREAD_RENDER_PAGE_GAP_FILL_EXHAUSTED");
  };
  return (threadId, targetSeqNo) => {
    const generation = currentAccountScopeGeneration();
    const loadKey = scopedLoadKey(threadId, generation);
    const previous = aroundLoads.get(loadKey) ?? Promise.resolve();
    const pending = previous
      .catch(() => undefined)
      .then(() =>
        isCurrentAccountScopeGeneration(generation)
          ? run(threadId, targetSeqNo, generation)
          : Promise.resolve(),
      )
      .finally(() => {
        if (aroundLoads.get(loadKey) === pending) aroundLoads.delete(loadKey);
      });
    aroundLoads.set(loadKey, pending);
    return pending;
  };
}
