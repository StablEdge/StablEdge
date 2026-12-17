/**
 * 对话内查找的高亮与定位（挂在每个对话视图上）。
 *
 * - 查找打开且有关键词：建一个 FindPainter 给所有命中登记 Range（只高亮关键词本身），
 *   当前命中单独一层颜色；关闭查找即 dispose，高亮全部清掉。
 * - 定位请求（store 的 revealByThread）：目标轮次可能还不在渲染窗口、关键词可能在折叠
 *   内容里。窗口和折叠各自订阅同一请求自行放回 / 展开（见 useFindRevealHit），这里逐帧
 *   等 DOM 里出现该段的第 ordinal 处命中，再把关键词本身滚到视口中央；轮次重渲（窗口
 *   加载完成）时重新计帧。等不到就退回滚到段落。
 * - 没有关键词（全局搜索 / 通知 / 问题卡等一次性跳转）或 WebView 不支持 Highlight API：落点走公共的
 *   跳转高亮（useJumpHighlight），底色闪现 JUMP_HIGHLIGHT_MS 后淡回并摘掉。
 * - 没有 ordinal 的一次性跳转：定位成功即按 nonce 标记已消费，之后切出再切入不再滚动、不再闪现。
 * - 查找命中：定位时持有跟随（onBeforeNavigate 带 onCancel），流式输出不把视口拉回底部；
 *   关掉查找时交还并按几何重判（停在底部附近就恢复跟随），用户自己滚动或点「回到底部」即撤销。
 */
import { useEffect, useId, useRef } from "react";
import { useJumpHighlight } from "../jump-highlight/jumpHighlight";
import { FIND_ACTIVE_ATTR, FIND_REVEAL_MAX_FRAMES, FIND_REVEAL_SETTLE_MS } from "./constants";
import { useConversationFindStore, type ConversationRevealRequest } from "./conversationFindStore";
import { pendingReveal } from "./pendingReveal";
import { segmentRoots } from "./domTextRanges";
import { FindPainter } from "./findPainter";
import { supportsFindHighlights } from "./findHighlights";
import { findScrollBehavior } from "./findMotion";
import { rangeVisibleIn, scrollRangeIntoView } from "./scrollToRange";
import { normalizeNeedle } from "./searchText";

const EMPTY_QUERY = "";

function clearMarks(scope: ParentNode) {
  scope
    .querySelectorAll(`[${FIND_ACTIVE_ATTR}]`)
    .forEach((node) => node.removeAttribute(FIND_ACTIVE_ATTR));
}

function markRoots(roots: HTMLElement[]) {
  for (const root of roots) root.setAttribute(FIND_ACTIVE_ATTR, "true");
}

interface PendingReveal {
  request: ConversationRevealRequest;
  framesLeft: number;
}

export function useConversationFindReveal(
  active: boolean,
  threadId: string | null,
  scrollContainerRef: React.RefObject<HTMLDivElement | null>,
  renderVersion: unknown,
  onBeforeNavigate?: (onCancel?: () => void) => (() => void) | void,
) {
  const owner = `${threadId ?? ""}:${useId()}`;
  const request = useConversationFindStore((s) =>
    threadId ? s.revealByThread[threadId] : undefined,
  );
  const pendingRequest = pendingReveal(request);
  const consumeReveal = useConversationFindStore((s) => s.consumeReveal);
  const findOpen = useConversationFindStore((s) =>
    threadId ? Boolean(s.byThread[threadId]?.open) : false,
  );
  const query = useConversationFindStore((s) =>
    threadId ? (s.byThread[threadId]?.query ?? EMPTY_QUERY) : EMPTY_QUERY,
  );
  const needle = active && findOpen ? normalizeNeedle(query) : "";
  const painterRef = useRef<FindPainter | null>(null);
  const pendingRef = useRef<PendingReveal | null>(null);
  const frameRef = useRef(0);
  const settleRef = useRef(0);
  const highlight = useJumpHighlight();
  const navigateRef = useRef(onBeforeNavigate);
  navigateRef.current = onBeforeNavigate;
  /** 查找命中的跟随持有交还函数；被撤销（用户滚动、回到底部）时置空。 */
  const holdRef = useRef<(() => void) | null>(null);
  const releaseHold = useRef(() => {
    const release = holdRef.current;
    if (!release) return;
    holdRef.current = null;
    release();
    // 交还后按几何重判一次：贴底逻辑对「回到底部附近」的 scroll 一律解锁。
    scrollContainerRef.current?.dispatchEvent(new Event("scroll"));
  }).current;

  // 绘制器生命周期：有关键词才建，关键词变化只换 needle（不重建 observer）。
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!needle || !container) {
      painterRef.current?.dispose();
      painterRef.current = null;
      return;
    }
    if (painterRef.current) painterRef.current.setNeedle(needle);
    else painterRef.current = new FindPainter(owner, container, needle);
  }, [needle, owner, scrollContainerRef]);

  useEffect(
    () => () => {
      painterRef.current?.dispose();
      painterRef.current = null;
      cancelAnimationFrame(frameRef.current);
      window.clearTimeout(settleRef.current);
      releaseHold();
    },
    [releaseHold],
  );

  const attempt = useRef<() => void>(() => {});
  attempt.current = () => {
    const container = scrollContainerRef.current;
    const pending = pendingRef.current;
    if (!container || !pending) return;
    const { segmentId, ordinal } = pending.request;
    const roots = segmentRoots(container, segmentId);
    const painter = painterRef.current;
    const wantsWord = Boolean(painter) && ordinal !== undefined;
    painter?.flush();
    const range = wantsWord ? (painter?.currentRange() ?? null) : null;
    pending.framesLeft -= 1;
    if (roots.length > 0) {
      // 先打标：提示条等按该属性自行展开，展开后关键词才进 DOM。
      clearMarks(container);
      markRoots(roots);
    }
    const waiting = roots.length === 0 || (wantsWord && !range);
    if (waiting && pending.framesLeft > 0) {
      frameRef.current = requestAnimationFrame(() => attempt.current());
      return;
    }
    // 段落所在的页还没取回：保留请求，等下一次轮次重渲（renderVersion）再试。
    if (roots.length === 0) return;
    pendingRef.current = null;
    // 关键词没法逐字高亮（一次性跳转没有关键词、WebView 不支持 Highlight API）：落点闪现底色。
    if (!range || !supportsFindHighlights()) highlight.flash(roots);
    if (ordinal === undefined && threadId) {
      // 一次性跳转：请求标记已消费（不再钉住窗口 / 重复定位）。
      consumeReveal(threadId, pending.request.nonce);
    }
    if (ordinal === undefined) navigateRef.current?.();
    else {
      // 查找命中要一直停在关键词处：只锁不持有时，平滑滚动头几帧还在底部容差内就会解锁，
      // 流式的下一次内容变化又把视口贴回底部。新持有顶替旧的时旧的 onCancel 先把引用置空。
      const release = navigateRef.current?.(() => {
        holdRef.current = null;
      });
      holdRef.current = release ?? null;
    }
    const behavior = findScrollBehavior();
    if (range) {
      scrollRangeIntoView(range, container, behavior);
      window.clearTimeout(settleRef.current);
      // 折叠展开动画会继续推高度；动画结束后关键词跑出视口就再校正一次。
      settleRef.current = window.setTimeout(() => {
        const latest = painterRef.current?.currentRange();
        if (latest && !rangeVisibleIn(latest, container)) {
          scrollRangeIntoView(latest, container, "auto");
        }
      }, FIND_REVEAL_SETTLE_MS);
      return;
    }
    const root = roots[0];
    if (typeof root.scrollIntoView === "function")
      root.scrollIntoView({ block: "center", behavior });
  };

  const schedule = () => {
    cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => attempt.current());
  };

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    // 刚被消费的一次性跳转：不再定位，闪现交给跳转高亮自己的计时器收尾。
    if (active && request && !pendingRequest) return;
    if (!active || !pendingRequest) {
      pendingRef.current = null;
      cancelAnimationFrame(frameRef.current);
      highlight.stop();
      painterRef.current?.setCurrent(null);
      clearMarks(container);
      releaseHold();
      return;
    }
    highlight.stop();
    painterRef.current?.setCurrent(pendingRequest.segmentId, pendingRequest.ordinal ?? 0);
    pendingRef.current = { request: pendingRequest, framesLeft: FIND_REVEAL_MAX_FRAMES };
    schedule();
    // schedule 只读 ref；needle 变化后 painter 已换，需要按新关键词重新定位。
    // request 只用于区分「已消费」与「没有请求」。
  }, [active, pendingRequest, request, needle, scrollContainerRef, highlight, releaseHold]);

  // 窗口加载 / 轮次重渲后，仍在等待的定位重新计帧；已定位的不再滚动（流式时不乱跳）。
  useEffect(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    pending.framesLeft = FIND_REVEAL_MAX_FRAMES;
    schedule();
  }, [renderVersion]);
}
