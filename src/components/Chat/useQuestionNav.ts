/**
 * 对话问题导航：只收集用户发出的问题，用来在右侧做提纲跳转。
 *
 * 旧版 `sd-anchorBar` 是按气泡高度画的小地图（用户 + 助手各一条色块），
 * 长回答会把轨道挤满短横线，问题本身反而看不见。这里改成只跟 user turn 走。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RenderTurn } from "../../stores/chatStore";
import { chatTrace, scrollSnapshot } from "../../features/chat/render-window/trace";
import { useJumpSettle } from "../../features/chat/question-nav/useJumpSettle";
import { useJumpLanding, useRoundFlash } from "../../features/chat/question-nav/useJumpLanding";
import { useJumpActiveLock } from "../../features/chat/question-nav/useJumpActiveLock";
import { useJumpPause } from "../../features/chat/question-nav/useJumpPause";
import {
  NAV_JUMP_SCROLL_BEHAVIOR,
  findRound,
  releaseAfterScroll,
  scrollToTarget,
  type QuestionNavTarget,
} from "../../features/chat/question-nav/jumpTarget";
import { NO_HOLD } from "../../features/chat/render-window/navigationHold";
import { collectUserQuestions, sameQuestions, type UserQuestionAnchor } from "./questionNavModel";

export type { QuestionNavTarget };
// 问题数据层（锚点类型、摘要、收集与比较）拆到 questionNavModel，这里再导出，调用方不用改。
export {
  QUESTION_NAV_PREVIEW_TRUNCATE,
  questionPreview,
  replyModelByUserTurn,
  type UserQuestionAnchor,
} from "./questionNavModel";

export interface UseQuestionNavOpts {
  turns: RenderTurn[];
  questionAnchors?: UserQuestionAnchor[];
  renderedTurns?: RenderTurn[];
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  onRequestQuestionFocus?: (question: UserQuestionAnchor | null) => void;
  /**
   * 程序化滚动前调用，让自动贴底先锁定并持有（scroll 事件是异步的），返回定位结束后的交还函数；
   * 用户自己滚动或新发送撤销持有时调用 `onCancel`，这里据此放弃待定位。
   */
  onBeforeNavigate?: (onCancel?: () => void) => (() => void) | void;
  /** 让已加载的轮次进入渲染窗口；该轮还没加载时返回 false。 */
  revealRound?: (turnId: string) => boolean;
  /** 渲染窗口的裁剪暂停标记（useRoundWindow）：跳转期间置为 true。 */
  trimPauseRef?: React.RefObject<boolean>;
}

/** 视口顶部往下留一点余量，避免吸顶用户气泡刚贴顶就被判成下一条。 */
const ACTIVE_TOP_OFFSET = 32;

export function useQuestionNav({
  turns,
  questionAnchors,
  renderedTurns = turns,
  scrollContainerRef,
  contentRef,
  onRequestQuestionFocus,
  onBeforeNavigate,
  revealRound,
  trimPauseRef,
}: UseQuestionNavOpts) {
  const [questions, setQuestions] = useState<UserQuestionAnchor[]>(
    () => questionAnchors ?? collectUserQuestions(turns),
  );
  const [activeIdx, setActiveIdx] = useState(0);
  const navRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef(0);
  const pendingTurnIdRef = useRef<string | null>(null);
  const pendingTargetRef = useRef<QuestionNavTarget>("question");
  const jumpSettle = useJumpSettle(pendingTurnIdRef, renderedTurns);
  const flashRound = useRoundFlash();
  const activeLock = useJumpActiveLock();
  const jumpPause = useJumpPause(trimPauseRef);
  const beginJump = jumpPause.begin;
  const questionIndexRef = useRef(new Map<string, number>());
  questionIndexRef.current = useMemo(
    () => new Map(questions.map((question, index) => [question.turnId, index])),
    [questions],
  );

  useEffect(() => {
    const next = questionAnchors ?? collectUserQuestions(turns);
    setQuestions((prev) => (sameQuestions(prev, next) ? prev : next));
  }, [questionAnchors, turns]);

  const updateFromScroll = useCallback(() => {
    const scrollBox = scrollContainerRef.current;
    const content = contentRef.current;
    if (!scrollBox || !content) return;
    // 切 tab 保活的 display:none 期间 rect 全是 0，按它算会把当前项写成最后一个已挂载轮次。
    if (typeof scrollBox.checkVisibility === "function" && !scrollBox.checkVisibility()) return;
    // 刚点过导航：落定前、以及落定后视口没被滚走时，高亮停在点的那条（见 useJumpActiveLock）。
    const locked = activeLock.resolve(scrollBox, content, questionIndexRef.current);
    if (locked !== null) {
      setActiveIdx((prev) => (prev === locked ? prev : locked));
      return;
    }
    const rounds = content.querySelectorAll<HTMLElement>("[data-round-id]");
    if (rounds.length === 0) {
      setActiveIdx((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const threshold = scrollBox.getBoundingClientRect().top + ACTIVE_TOP_OFFSET;
    let next = -1;
    let firstMounted = -1;
    for (const round of rounds) {
      const questionIndex = questionIndexRef.current.get(round.dataset.roundId ?? "");
      if (questionIndex === undefined) continue;
      if (firstMounted < 0) firstMounted = questionIndex;
      // 轮次按文档顺序排列：第一个越过阈值的之后都在它下面。
      if (round.getBoundingClientRect().top > threshold) break;
      next = questionIndex;
    }
    // 视口上方的轮次可能尚未挂载：此时当前问题就是首个已挂载气泡的前一条。
    if (next < 0) next = Math.max(0, firstMounted - 1);
    setActiveIdx((prev) => (prev === next ? prev : next));
  }, [activeLock, contentRef, scrollContainerRef]);

  const scheduleUpdate = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      updateFromScroll();
    });
  }, [updateFromScroll]);

  useEffect(() => {
    const scrollBox = scrollContainerRef.current;
    const content = contentRef.current;
    if (!scrollBox || !content) return;

    scrollBox.addEventListener("scroll", scheduleUpdate, { passive: true });
    const ro = new ResizeObserver(scheduleUpdate);
    ro.observe(content);
    ro.observe(scrollBox);
    scheduleUpdate();

    return () => {
      scrollBox.removeEventListener("scroll", scheduleUpdate);
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      ro.disconnect();
    };
  }, [contentRef, scheduleUpdate, scrollContainerRef]);

  useEffect(() => {
    scheduleUpdate();
  }, [questions, scheduleUpdate]);

  // 跳转函数引用恒定（导航 memo 靠它），调用时经 ref 取最新的问题列表与回调。
  const latestRef = useRef({ questions, onBeforeNavigate, onRequestQuestionFocus, revealRound });
  latestRef.current = { questions, onBeforeNavigate, onRequestQuestionFocus, revealRound };
  // 交还自动贴底持有的函数：待定位时是原始交还，滚动发出后换成「等 scrollend 再交还」。
  const releaseHoldRef = useRef<() => void>(NO_HOLD);

  // 自动贴底的持有被撤销（用户自己滚动、新发送、新的流式输出）：尊重用户的新意图，不再拉过去。
  const cancelPending = useCallback(() => {
    activeLock.clear();
    scheduleUpdate();
    const turnId = pendingTurnIdRef.current;
    if (!turnId) return;
    chatTrace("nav.jump.cancel", { turnId });
    pendingTurnIdRef.current = null;
    jumpSettle.settle();
  }, [activeLock, jumpSettle, scheduleUpdate]);

  const scrollToQuestion = useCallback(
    (idx: number, target: QuestionNavTarget = "question") => {
      const content = contentRef.current;
      const { questions: list, onBeforeNavigate: beforeNavigate } = latestRef.current;
      const question = list[idx];
      if (!content || !question) return;
      const round = findRound(content, question.turnId);
      // 导航点击是明确的定位意图，优先于跟随底部：先锁住并持有，定位引起的 scroll 不解锁。
      releaseHoldRef.current();
      const hold = beforeNavigate?.(cancelPending);
      // 交还持有时一并恢复历史哨兵与空闲裁剪（useJumpPause）。
      const release = beginJump(typeof hold === "function" ? hold : NO_HOLD);
      releaseHoldRef.current = release;
      const lockToken = activeLock.lock(question.turnId);
      setActiveIdx(idx);
      if (round) {
        pendingTurnIdRef.current = null;
        jumpSettle.settle();
        const scrollBox = scrollContainerRef.current;
        const distance = scrollBox
          ? Math.abs(round.getBoundingClientRect().top - scrollBox.getBoundingClientRect().top)
          : 0;
        chatTrace("nav.jump.mounted", {
          idx,
          turnId: question.turnId,
          distance: Math.round(distance),
          ...scrollSnapshot(scrollBox),
        });
        // 远近一律即时定位（见 NAV_JUMP_SCROLL_BEHAVIOR），定位后立即记下落点供高亮锁比对。
        scrollToTarget(scrollBox, round, target, NAV_JUMP_SCROLL_BEHAVIOR);
        activeLock.pin(scrollBox, round);
        releaseHoldRef.current = releaseAfterScroll(scrollBox, release);
        flashRound(round, target);
        return;
      }
      chatTrace("nav.jump.request", { idx, turnId: question.turnId, seqNo: question.seqNo });
      pendingTurnIdRef.current = question.turnId;
      pendingTargetRef.current = target;
      const settled = jumpSettle.begin(() => {
        // 已加载但被窗口裁掉的轮次直接移进窗口；还没加载才请求补页。
        if (latestRef.current.revealRound?.(question.turnId)) return;
        latestRef.current.onRequestQuestionFocus?.(question);
      });
      // 超时没落定也要交还持有；落定时 releaseHoldRef 已换成等 scrollend 的版本。
      void settled.then(() => {
        if (releaseHoldRef.current === release) release();
        // 没落定就结束（超时、被顶替）：解锁，回到按滚动位置推算。
        if (activeLock.dropUnpinned(lockToken)) scheduleUpdate();
      });
      return settled;
    },
    [
      activeLock,
      beginJump,
      cancelPending,
      contentRef,
      flashRound,
      jumpSettle,
      scheduleUpdate,
      scrollContainerRef,
    ],
  );

  const onLanded = useCallback(
    (round: HTMLElement) => {
      activeLock.pin(scrollContainerRef.current, round);
      releaseHoldRef.current = releaseAfterScroll(
        scrollContainerRef.current,
        releaseHoldRef.current,
      );
      // 落定要等几帧（见 useJumpLanding），这里直接撤加载层，不再等下一次渲染去发现。
      jumpSettle.settle();
      flashRound(round, pendingTargetRef.current);
      latestRef.current.onRequestQuestionFocus?.(null);
    },
    [activeLock, flashRound, jumpSettle, scrollContainerRef],
  );
  useJumpLanding({
    pendingTurnIdRef,
    pendingTargetRef,
    contentRef,
    scrollContainerRef,
    turns,
    renderedTurns,
    revealRound,
    onLanded,
  });

  // 导航列出整条对话的全部用户问题（与 DOM 窗口无关）；只有一条时没有跳转意义。
  const visible = questions.length > 1;
  const { jumping } = jumpPause;

  return useMemo(
    () => ({ questions, visible, activeIdx, navRef, scrollToQuestion, jumping }),
    [questions, visible, activeIdx, scrollToQuestion, jumping],
  );
}
