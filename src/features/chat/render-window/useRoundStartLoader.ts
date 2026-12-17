import { useCallback, useState } from "react";
import { useChatStore } from "../../../stores/chatStore";
import type { ThreadRenderPageState } from "../../../stores/chatState";
import { ROUND_START_MAX_PAGES } from "./constants";

export const ROUND_START_STATE = {
  IDLE: "idle",
  LOADING: "loading",
  ERROR: "error",
} as const;
export type RoundStartState = (typeof ROUND_START_STATE)[keyof typeof ROUND_START_STATE];

const USER_ROLE = "user";

function renderPageOf(threadId: string): ThreadRenderPageState | undefined {
  return useChatStore.getState().renderPagesByThread?.[threadId];
}

/** 渲染页里是否已有比 `cursor` 更早的用户段（本轮或更早一轮的起点已补进来）。 */
function hasStartBefore(page: ThreadRenderPageState, cursor: number): boolean {
  return page.segments.some((segment) => segment.role === USER_ROLE && segment.seqNo < cursor);
}

/**
 * 占位条的「加载起点」：沿用现有的向前翻页（`loadEarlierMessages`），一页页补到出现更早的
 * 用户段（本轮起点）、没有更早记录或补满 ROUND_START_MAX_PAGES 为止。补进来的页由
 * scroll anchoring 停在原处，首轮换成真正的起点后占位条自然卸载。
 * 自动加载更早记录进行中时也显示「正在加载」，不重复发请求。
 */
export function useRoundStartLoader(threadId: string | null): {
  state: RoundStartState;
  load: () => Promise<void>;
} {
  const [phase, setPhase] = useState<RoundStartState>(ROUND_START_STATE.IDLE);
  const loadingEarlier = useChatStore((state) =>
    threadId ? Boolean(state.renderPagesByThread?.[threadId]?.loadingEarlier) : false,
  );
  const load = useCallback(async () => {
    if (!threadId) return;
    const cursor = renderPageOf(threadId)?.minSeqNo;
    if (cursor === null || cursor === undefined) return;
    setPhase(ROUND_START_STATE.LOADING);
    try {
      for (let pageCount = 0; pageCount < ROUND_START_MAX_PAGES; pageCount += 1) {
        const before = renderPageOf(threadId);
        if (!before?.hasMoreBefore || hasStartBefore(before, cursor)) break;
        await useChatStore.getState().loadEarlierMessages(threadId);
        // 没补进新页（被换号重载、页已失效）就停下，免得空转到上限。
        if (renderPageOf(threadId)?.minSeqNo === before.minSeqNo) break;
      }
      setPhase(ROUND_START_STATE.IDLE);
    } catch {
      setPhase(ROUND_START_STATE.ERROR);
    }
  }, [threadId]);
  const state =
    phase === ROUND_START_STATE.IDLE && loadingEarlier ? ROUND_START_STATE.LOADING : phase;
  return { state, load };
}
