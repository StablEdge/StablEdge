/**
 * 阶段 2b：轮次渲染窗口（参照 Telegram Web K 的 `sliceViewport`）。
 *
 * 数据（渲染页 + 内存历史）不动，只控制挂载哪些轮次：
 * - 滚动停下 `ROUND_WINDOW_IDLE_MS` 后，裁掉视口上下各 `max(700px, 视口高) × 2` 以外的轮次，
 *   至少保留 5 轮；停在底部跟随时只裁顶部。有搜索定位、正在补页或问题导航跳转还没落定
 *   （`trimPauseRef`）时不裁。
 * - 滚到窗口边缘时按批放回（顶部沿用历史哨兵，底部是对称的哨兵）。
 * - 新发送或点"回到底部"时窗口直接重置为尾部，而不是逐批放回。
 * 增删都以轮次为单位；顶部变化由 `PrependScrollAnchor` 按可见轮次补偿，底部变化不影响
 * 视口上方内容。不估算任何未挂载内容的高度。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RenderRound } from "../../../stores/historyWindow";
import { isNearBottom } from "../../../components/Chat/chatScrollLogic";
import {
  ROUND_WINDOW_BATCH,
  ROUND_WINDOW_IDLE_MS,
  ROUND_WINDOW_MIN_MARGIN_PX,
  ROUND_WINDOW_MIN_ROUNDS,
  ROUND_WINDOW_SCREENS,
  ROUND_WINDOW_TAIL,
} from "./constants";
import { chatTrace } from "./trace";

export interface RoundRect {
  top: number;
  bottom: number;
}

/**
 * 已挂载轮次中应保留的下标区间；不需要裁剪时返回 null。
 * `keepTail` 为真（停在底部跟随）时末尾不裁。
 */
export function computeKeepRange(
  rects: RoundRect[],
  viewportTop: number,
  viewportBottom: number,
  margin: number,
  minRounds: number,
  keepTail: boolean,
): { first: number; last: number } | null {
  const count = rects.length;
  if (count <= minRounds) return null;
  const zoneTop = viewportTop - margin;
  const zoneBottom = viewportBottom + margin;
  let first = rects.findIndex((rect) => rect.bottom > zoneTop);
  if (first < 0) first = count - 1;
  let last = first;
  for (let index = count - 1; index >= first; index -= 1) {
    if (rects[index].top < zoneBottom) {
      last = index;
      break;
    }
  }
  if (keepTail) last = count - 1;
  while (last - first + 1 < minRounds) {
    if (last < count - 1) last += 1;
    else if (first > 0) first -= 1;
    else break;
  }
  if (first === 0 && last === count - 1) return null;
  return { first, last };
}

interface WindowBounds {
  /** 窗口首轮；null 表示从已加载的第一轮开始。 */
  startId: string | null;
  /** 窗口末轮；null 表示一直到最新一轮（贴尾）。 */
  endId: string | null;
}

const FULL_WINDOW: WindowBounds = { startId: null, endId: null };

function boundsFor(rounds: RenderRound[], start: number, end: number): WindowBounds {
  return {
    startId: start <= 0 ? null : (rounds[start]?.id ?? null),
    endId: end >= rounds.length - 1 ? null : (rounds[end]?.id ?? null),
  };
}

export interface UseRoundWindowOptions {
  rounds: RenderRound[];
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  contentWrapRef: React.RefObject<HTMLDivElement | null>;
  latestRoundId: string | null;
  /** 后台送达也有真实轮次，但不能为它卸载正在阅读的旧轮次。 */
  sentByUser?: boolean;
  /** 有进行中的定位 / 补页时不裁剪。 */
  busy: boolean;
  /** 需要挂载的目标轮次（搜索定位）；不在窗口内时把窗口移过去。 */
  revealRoundId?: string | null;
}

export function useRoundWindow({
  rounds,
  scrollContainerRef,
  contentWrapRef,
  latestRoundId,
  sentByUser = true,
  busy,
  revealRoundId = null,
}: UseRoundWindowOptions) {
  const [bounds, setBounds] = useState<WindowBounds>(FULL_WINDOW);

  const { visibleRounds, startIndex, endIndex } = useMemo(() => {
    const last = rounds.length - 1;
    let start = bounds.startId ? rounds.findIndex((round) => round.id === bounds.startId) : 0;
    let end = bounds.endId ? rounds.findIndex((round) => round.id === bounds.endId) : last;
    if (start < 0) start = 0;
    if (end < 0) end = last;
    if (end < start) {
      start = 0;
      end = last;
    }
    const visible = start === 0 && end === last ? rounds : rounds.slice(start, end + 1);
    return { visibleRounds: visible, startIndex: start, endIndex: end };
  }, [bounds, rounds]);

  const stateRef = useRef({ rounds, startIndex, endIndex, busy });
  stateRef.current = { rounds, startIndex, endIndex, busy };
  /**
   * 问题导航跳转进行中（useQuestionNav 写入）。导航在本 hook 之后才调用，拿不到它的渲染值，
   * 所以用 ref：移窗后等待落位的几帧里空闲裁剪若触发，会把刚移进窗口、还在视口外的目标又裁掉。
   */
  const trimPauseRef = useRef(false);

  const hasMoreAbove = startIndex > 0;
  const hasMoreBelow = endIndex < rounds.length - 1;

  const expandUp = useCallback(() => {
    const { rounds: all, startIndex: start, endIndex: end } = stateRef.current;
    if (start <= 0) return;
    chatTrace("window.expand", { side: "top", from: start });
    setBounds(boundsFor(all, Math.max(0, start - ROUND_WINDOW_BATCH), end));
  }, []);

  const expandDown = useCallback(() => {
    const { rounds: all, startIndex: start, endIndex: end } = stateRef.current;
    if (end >= all.length - 1) return;
    chatTrace("window.expand", { side: "bottom", from: end });
    setBounds(boundsFor(all, start, end + ROUND_WINDOW_BATCH));
  }, []);

  const resetToTail = useCallback(() => {
    const { rounds: all } = stateRef.current;
    chatTrace("window.resetToTail", { rounds: all.length });
    setBounds(boundsFor(all, all.length - ROUND_WINDOW_TAIL, all.length - 1));
  }, []);

  /** 让某一轮进入窗口；该轮不在已加载数据里时返回 false，交给调用方补页。 */
  const reveal = useCallback((roundId: string): boolean => {
    const { rounds: all, startIndex: start, endIndex: end } = stateRef.current;
    const index = all.findIndex((round) => round.id === roundId);
    if (index < 0) return false;
    if (index >= start && index <= end) return true;
    chatTrace("window.reveal", { roundId, index });
    setBounds(boundsFor(all, index - 2, index + ROUND_WINDOW_BATCH));
    return true;
  }, []);

  // 新发送：最新一轮必须挂载，用户气泡置顶与流式贴底都依赖它。
  const latestRef = useRef(latestRoundId);
  useLayoutEffect(() => {
    if (latestRef.current === latestRoundId) return;
    latestRef.current = latestRoundId;
    if (!latestRoundId || !sentByUser) return;
    if (stateRef.current.endIndex < stateRef.current.rounds.length - 1) resetToTail();
  }, [latestRoundId, resetToTail, sentByUser]);

  useLayoutEffect(() => {
    if (revealRoundId) reveal(revealRoundId);
  }, [reveal, revealRoundId]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    let timer = 0;
    const trim = () => {
      const state = stateRef.current;
      const content = contentWrapRef.current;
      if (!content) return;
      if (state.busy || trimPauseRef.current) {
        schedule();
        return;
      }
      const rows = [...content.querySelectorAll<HTMLElement>("[data-round-id]")];
      const rects = rows.map((row) => row.getBoundingClientRect());
      const box = container.getBoundingClientRect();
      const following =
        state.endIndex >= state.rounds.length - 1 &&
        isNearBottom({
          scrollHeight: container.scrollHeight,
          scrollTop: container.scrollTop,
          clientHeight: container.clientHeight,
        });
      const margin =
        Math.max(ROUND_WINDOW_MIN_MARGIN_PX, container.clientHeight) * ROUND_WINDOW_SCREENS;
      const keep = computeKeepRange(
        rects,
        box.top,
        box.bottom,
        margin,
        ROUND_WINDOW_MIN_ROUNDS,
        following,
      );
      if (!keep) return;
      const firstId = rows[keep.first].dataset.roundId;
      const lastId = rows[keep.last].dataset.roundId;
      const start = state.rounds.findIndex((round) => round.id === firstId);
      const end = state.rounds.findIndex((round) => round.id === lastId);
      if (start < 0 || end < 0) return;
      chatTrace("window.trim", {
        mounted: rows.length,
        kept: keep.last - keep.first + 1,
        start,
        end,
        following,
      });
      setBounds(boundsFor(state.rounds, start, end));
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(trim, ROUND_WINDOW_IDLE_MS);
    };
    container.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      window.clearTimeout(timer);
      container.removeEventListener("scroll", schedule);
    };
  }, [contentWrapRef, rounds.length, scrollContainerRef]);

  return {
    visibleRounds,
    hasMoreAbove,
    hasMoreBelow,
    expandUp,
    expandDown,
    resetToTail,
    reveal,
    trimPauseRef,
  };
}
