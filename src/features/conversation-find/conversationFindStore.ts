import { create } from "zustand";

export interface ConversationFindMatch {
  segmentId: string;
  /** 在本 segment 内是第几处命中（0 起）；与 DOM 侧按出现顺序找到的 range 一一对应。 */
  ordinal: number;
  /** 在 segment 可见文字里的偏移（调试与排序用，DOM 定位不依赖它）。 */
  start: number;
  end: number;
  /** 仅数据库命中携带；版本不同时不得用旧偏移定位。 */
  revision?: number;
}

interface ThreadFindState {
  open: boolean;
  query: string;
  matches: ConversationFindMatch[];
  activeIndex: number;
  /** 每次 `open` 自增：查找条已打开时再次触发也能重新聚焦并全选输入框。 */
  focusNonce: number;
  staleNonce?: number;
}

export interface ConversationRevealRequest {
  segmentId: string;
  nonce: number;
  /** 段内第几处命中；缺省表示只定位到段落（通知 / 全局搜索 / 问题卡跳转）。 */
  ordinal?: number;
  /**
   * 一次性跳转（无 ordinal）已定位完成：不再滚动、打标、钉住窗口，只让投影继续保住锚点附近，
   * 直到兜底清除（新用户轮、回到底部、发送）。再次 requestReveal 会重置为待定位。
   */
  consumed?: boolean;
  revision?: number;
}

interface ConversationFindStore {
  byThread: Record<string, ThreadFindState>;
  revealByThread: Record<string, ConversationRevealRequest>;
  open: (threadId: string) => void;
  close: (threadId: string) => void;
  setQuery: (threadId: string, query: string) => void;
  invalidate: (threadId: string) => void;
  setMatches: (threadId: string, matches: ConversationFindMatch[]) => void;
  setActiveIndex: (threadId: string, index: number) => void;
  next: (threadId: string) => void;
  prev: (threadId: string) => void;
  requestReveal: (threadId: string, segmentId: string, ordinal?: number, revision?: number) => void;
  clearReveal: (threadId: string) => void;
  /** 一次性跳转定位完成：按 nonce 标记已消费（期间又来了新请求则不动）。 */
  consumeReveal: (threadId: string, nonce: number) => void;
  /** 兜底清除非查找类（无 ordinal）请求；Ctrl+F 的请求不受影响。 */
  clearNavigationReveal: (threadId: string) => void;
}

const EMPTY: ThreadFindState = {
  open: false,
  query: "",
  matches: [],
  activeIndex: -1,
  focusNonce: 0,
};

// 回退必须是模块级稳定引用，避免该函数被误用为 zustand selector 时快照永远在变。
function ensure(state: ConversationFindStore["byThread"], threadId: string): ThreadFindState {
  return state[threadId] ?? EMPTY;
}

function sameMatch(a: ConversationFindMatch | undefined, b: ConversationFindMatch): boolean {
  return Boolean(a && a.segmentId === b.segmentId && a.ordinal === b.ordinal);
}

/**
 * 新一批命中里当前命中的位置：流式追加只会在末尾或在写段落里多出命中，按（段, 序号）
 * 找回原来那一处，计数变了当前命中也不跳；原命中消失时停在原序号附近。
 */
export function carryActiveIndex(
  previous: ConversationFindMatch[],
  previousIndex: number,
  matches: ConversationFindMatch[],
): number {
  if (matches.length === 0) return -1;
  if (previousIndex < 0) return 0;
  const current = previous[previousIndex];
  if (current) {
    const index = matches.findIndex((match) => sameMatch(current, match));
    if (index >= 0) return index;
  }
  return Math.min(previousIndex, matches.length - 1);
}

function sameMatches(a: ConversationFindMatch[], b: ConversationFindMatch[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (match, i) =>
      sameMatch(b[i], match) &&
      match.revision === b[i].revision &&
      match.start === b[i].start &&
      match.end === b[i].end,
  );
}

export const useConversationFindStore = create<ConversationFindStore>((set, get) => {
  const patch = (threadId: string, next: Partial<ThreadFindState>) =>
    set((s) => ({
      byThread: { ...s.byThread, [threadId]: { ...ensure(s.byThread, threadId), ...next } },
    }));

  return {
    byThread: {},
    revealByThread: {},

    open: (threadId) =>
      patch(threadId, { open: true, focusNonce: ensure(get().byThread, threadId).focusNonce + 1 }),

    close: (threadId) =>
      set((s) => {
        const revealByThread = { ...s.revealByThread };
        delete revealByThread[threadId];
        return {
          byThread: {
            ...s.byThread,
            [threadId]: {
              ...ensure(s.byThread, threadId),
              open: false,
              matches: [],
              activeIndex: -1,
            },
          },
          revealByThread,
        };
      }),

    setQuery: (threadId, query) => patch(threadId, { query, activeIndex: -1, matches: [] }),
    invalidate: (threadId) => {
      const prev = ensure(get().byThread, threadId);
      get().clearReveal(threadId);
      patch(threadId, { staleNonce: (prev.staleNonce ?? 0) + 1, activeIndex: -1, matches: [] });
    },

    setMatches: (threadId, matches) => {
      const prev = ensure(get().byThread, threadId);
      const activeIndex = carryActiveIndex(prev.matches, prev.activeIndex, matches);
      // 内容相同就不写：流式每个 token 都会重算一次，避免无谓的订阅者重渲。
      if (activeIndex === prev.activeIndex && sameMatches(prev.matches, matches)) return;
      patch(threadId, { matches, activeIndex });
    },

    setActiveIndex: (threadId, index) => patch(threadId, { activeIndex: index }),

    next: (threadId) => {
      const state = ensure(get().byThread, threadId);
      if (state.matches.length === 0) return;
      get().setActiveIndex(threadId, (state.activeIndex + 1) % state.matches.length);
    },

    prev: (threadId) => {
      const state = ensure(get().byThread, threadId);
      if (state.matches.length === 0) return;
      const count = state.matches.length;
      get().setActiveIndex(threadId, (state.activeIndex - 1 + count) % count);
    },

    requestReveal: (threadId, segmentId, ordinal, revision) =>
      set((s) => ({
        revealByThread: {
          ...s.revealByThread,
          [threadId]: {
            segmentId,
            ordinal,
            ...(revision === undefined ? {} : { revision }),
            consumed: false,
            nonce: (s.revealByThread[threadId]?.nonce ?? 0) + 1,
          },
        },
      })),

    clearReveal: (threadId) =>
      set((s) => {
        if (!s.revealByThread[threadId]) return s;
        const revealByThread = { ...s.revealByThread };
        delete revealByThread[threadId];
        return { revealByThread };
      }),

    consumeReveal: (threadId, nonce) =>
      set((s) => {
        const request = s.revealByThread[threadId];
        if (!request || request.nonce !== nonce || request.ordinal !== undefined) return s;
        if (request.consumed) return s;
        return {
          revealByThread: { ...s.revealByThread, [threadId]: { ...request, consumed: true } },
        };
      }),

    clearNavigationReveal: (threadId) => {
      const request = get().revealByThread[threadId];
      if (request && request.ordinal === undefined) get().clearReveal(threadId);
    },
  };
});
