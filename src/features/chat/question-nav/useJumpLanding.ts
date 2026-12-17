/**
 * 问题导航跳到未挂载轮次时的「待定位」落定：目标挂上、位置稳定后只滚一次，并闪现底色高亮。
 *
 * - 目标已加载但不在渲染窗口里：贴底时窗口被从顶部裁过（startId 非空），补页前插的页落在窗口
 *   起点之前，永远挂不上。这里每次数据或窗口变化都试着把它移进窗口；还没加载就等补页。
 * - 挂上后不立刻滚：填充层校准最新一轮的 min-height、长代码块与图片排版都会在接下来几帧改高度，
 *   早滚会被钳制在半路或落定后又被挤走。连续两帧目标位置和内容总高都不变才滚，最多等
 *   NAV_LANDING_MAX_FRAMES 帧。
 * - 放弃待定位（用户滚动、新发送、新的流式输出）由调用方清空 pendingTurnIdRef，帧回调据此停下。
 */
import { useCallback, useEffect, useRef } from "react";
import { chatTrace, scrollSnapshot } from "../render-window/trace";
import { useJumpHighlight } from "../../jump-highlight/jumpHighlight";
import {
  MODEL_SWITCH_DIVIDER_ATTR,
  NAV_JUMP_SCROLL_BEHAVIOR,
  USER_BUBBLE_SURFACE_ATTR,
  findRound,
  scrollToTarget,
  targetScrollTop,
  userBubbleIn,
  type QuestionNavTarget,
} from "./jumpTarget";

/** 目标挂上后最多等这么多帧让位置稳定；到了就按当时位置落下，不让加载层久等。 */
export const NAV_LANDING_MAX_FRAMES = 12;
/** 连续两帧的落点差在这个像素内视为已稳定（亚像素取整抖动）。 */
const NAV_LANDING_STABLE_PX = 1;

interface LandingSample {
  top: number;
  height: number;
}

function sameSample(a: LandingSample | null, b: LandingSample): boolean {
  return a !== null && Math.abs(a.top - b.top) <= NAV_LANDING_STABLE_PX && a.height === b.height;
}

/**
 * 闪现哪一块：切换行闪该轮顶部的分割线（没有就退回问题气泡），其余闪问题气泡。气泡闪的是圆角面板
 * 本身（外层还包着复制 / 分享行），找不到面板时退回外层。
 */
function flashTargetIn(round: HTMLElement, target: QuestionNavTarget): HTMLElement {
  if (target === "modelSwitch") {
    const divider = round.querySelector<HTMLElement>(`[${MODEL_SWITCH_DIVIDER_ATTR}]`);
    if (divider) return divider;
  }
  const bubble = userBubbleIn(round);
  return bubble.querySelector<HTMLElement>(`[${USER_BUBBLE_SURFACE_ATTR}]`) ?? bubble;
}

/**
 * 落定后闪现目标的底色：走所有跳转入口共用的 useJumpHighlight（时长 JUMP_HIGHLIGHT_MS，
 * 同一时刻只闪一处）。气泡面板与分割线都是自带底色的面板，直接闪它们的底色。
 */
export function useRoundFlash(): (round: HTMLElement, target?: QuestionNavTarget) => void {
  const { flash } = useJumpHighlight();
  return useCallback(
    (round: HTMLElement, target: QuestionNavTarget = "question") => {
      flash([flashTargetIn(round, target)]);
    },
    [flash],
  );
}

export interface UseJumpLandingOpts {
  pendingTurnIdRef: React.RefObject<string | null>;
  pendingTargetRef: React.RefObject<QuestionNavTarget>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  /** 已加载的全部轮次与渲染窗口里的轮次；任一变化都重新寻找目标。 */
  turns: unknown;
  renderedTurns: unknown;
  revealRound?: (turnId: string) => boolean;
  /** 滚动落定后调用（目标轮次的容器）。 */
  onLanded: (round: HTMLElement) => void;
}

export function useJumpLanding({
  pendingTurnIdRef,
  pendingTargetRef,
  contentRef,
  scrollContainerRef,
  turns,
  renderedTurns,
  revealRound,
  onLanded,
}: UseJumpLandingOpts) {
  const callbacksRef = useRef({ revealRound, onLanded });
  callbacksRef.current = { revealRound, onLanded };

  useEffect(() => {
    const turnId = pendingTurnIdRef.current;
    const content = contentRef.current;
    if (!turnId || !content) return;
    let frame = 0;
    let framesLeft = NAV_LANDING_MAX_FRAMES;
    let last: LandingSample | null = null;
    const land = (round: HTMLElement) => {
      const scrollBox = scrollContainerRef.current;
      chatTrace("nav.jump.pendingMounted", {
        turnId,
        waitedFrames: NAV_LANDING_MAX_FRAMES - framesLeft,
        ...scrollSnapshot(scrollBox),
      });
      scrollToTarget(scrollBox, round, pendingTargetRef.current, NAV_JUMP_SCROLL_BEHAVIOR);
      pendingTurnIdRef.current = null;
      callbacksRef.current.onLanded(round);
    };
    const step = () => {
      frame = 0;
      if (pendingTurnIdRef.current !== turnId) return;
      const round = findRound(content, turnId);
      if (!round) {
        // 已加载就移窗，窗口变化后本 effect 重跑；没加载就等补页带来的 turns 变化。
        callbacksRef.current.revealRound?.(turnId);
        return;
      }
      const scrollBox = scrollContainerRef.current;
      if (!scrollBox) {
        land(round);
        return;
      }
      const sample = {
        top: targetScrollTop(scrollBox, round, pendingTargetRef.current),
        height: scrollBox.scrollHeight,
      };
      if (sameSample(last, sample) || framesLeft <= 0) {
        land(round);
        return;
      }
      last = sample;
      framesLeft -= 1;
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [contentRef, pendingTargetRef, pendingTurnIdRef, renderedTurns, scrollContainerRef, turns]);
}
