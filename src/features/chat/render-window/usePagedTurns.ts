/**
 * 渲染页的 Host 分页入口：只负责"还有没有更早历史"与"再拉一页"；
 * 已加载的 turns 全部挂载，DOM 规模由分页决定。
 *
 * 页边界按 segment 数切，几乎总会把某一轮从中间切断：页首是没有 user turn 的
 * assistant/tool 半轮。半轮的 round id 会在上一页到达后消失（并入 user 轮），
 * 该轮的 DOM 会被整体重建，前插补偿与浏览器 scroll anchoring 都会丢失锚点。
 * 因此在还有更早历史时，把页首半轮暂时不渲染，等上一页到达再随完整轮次一起挂载。
 * 这些 turn 仍在渲染页数据里，不影响上下文。
 */
import { useCallback, useMemo } from "react";
import type { RenderTurn } from "../../../stores/chatStore";
import type { ThreadRenderPageState } from "../../../stores/chatState";
import { useChatStore } from "../../../stores/chatStore";
import { partIsPlanAnchor } from "../../../entities/chat/planAnchor";

function turnHasSegment(turn: RenderTurn, segmentId: string): boolean {
  if (turn.userSegmentId === segmentId) return true;
  return turn.parts.some(
    (part) =>
      ("segmentId" in part && part.segmentId === segmentId) || partIsPlanAnchor(part, segmentId),
  );
}

/** 去掉页首不完整的半轮；若半轮里有搜索定位目标或整页没有 user turn，则保留原样。 */
export function trimLeadingPartialRound(
  turns: RenderTurn[],
  hasMoreBefore: boolean,
  keepSegmentId?: string,
): RenderTurn[] {
  if (!hasMoreBefore) return turns;
  const firstUser = turns.findIndex((turn) => turn.role === "user");
  if (firstUser <= 0) return turns;
  if (keepSegmentId) {
    for (let index = 0; index < firstUser; index += 1) {
      if (turnHasSegment(turns[index], keepSegmentId)) return turns;
    }
  }
  return turns.slice(firstUser);
}

export function usePagedTurns(
  threadId: string | null,
  allTurns: RenderTurn[],
  renderPage: ThreadRenderPageState | undefined,
  revealSegmentId?: string,
) {
  const loadEarlierMessages = useChatStore((state) => state.loadEarlierMessages);
  const hasMoreHistory = Boolean(renderPage?.hasMoreBefore);
  const turns = useMemo(
    () => trimLeadingPartialRound(allTurns, hasMoreHistory, revealSegmentId),
    [allTurns, hasMoreHistory, revealSegmentId],
  );
  const loadMoreHistory = useCallback(() => {
    if (!threadId || !renderPage?.hasMoreBefore || renderPage.loadingEarlier) return;
    void loadEarlierMessages(threadId).catch(() => undefined);
  }, [loadEarlierMessages, renderPage?.hasMoreBefore, renderPage?.loadingEarlier, threadId]);

  return { turns, hasMoreHistory, loadMoreHistory };
}
