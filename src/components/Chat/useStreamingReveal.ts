import { useEffect, useRef, useState } from "react";
import { STREAMING_FADE_MS } from "./constants";

/**
 * 两次放字的最小间隔（ms）：约 30Hz。每次放字都要重新解析、渲染在写块，跟满屏幕刷新率
 * 没有观感收益（淡入由 CSS 动画逐帧插值），只会把在写块的渲染成本翻倍。
 */
const REVEAL_INTERVAL_MS = 33;
/**
 * 每次放出积压文字的比例分母：积压约在这么多次内放完（约 100ms）。store 每 50ms 合帧一次，
 * 一次合帧的文字铺在两次合帧之间分几次出现，而不是整批跳出。
 */
const REVEAL_DRAIN_STEPS = 3;
/** 积压超过该字数（切回标签、流结束时的追赶）不在段落边界停顿，避免长时间重播。 */
const PAUSE_MAX_BACKLOG = 300;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function nextRevealStep(content: string, current: number): { next: number; hold: boolean } {
  const target = content.length;
  let next = current + Math.max(1, Math.ceil((target - current) / REVEAL_DRAIN_STEPS));
  let hold = false;
  if (target - current <= PAUSE_MAX_BACKLOG) {
    const breakAt = content.indexOf("\n\n", Math.max(0, current - 1));
    if (breakAt !== -1 && breakAt + 2 <= next) {
      next = breakAt + 2;
      while (content[next] === "\n") next += 1;
      hold = true;
    }
  }
  if (next < target && isHighSurrogate(content.charCodeAt(next - 1))) next += 1;
  return { next: Math.min(next, target), hold };
}

/**
 * 把流式到达的文字按帧逐步放出，配合在写块的淡入动画形成逐字浮现。
 *
 * - 挂载时若正在流式，从 0 开始放出；否则直接显示全文（历史消息不重播）。
 * - 放到段落边界（空行）时停顿一个淡入时长：下一段一出字，上一段就会定稿为无动画渲染，
 *   不停顿的话上一段末尾还半透明的字会突然变实。
 * - 流结束后放完积压、再等最后一批字淡完，`revealing` 才变假，调用方据此切回非流式渲染。
 * - 内容缩短（正文撤回）时放出长度随之收回。
 */
export function useStreamingReveal(
  content: string,
  streaming: boolean,
): { text: string; revealing: boolean } {
  const [revealed, setRevealed] = useState(() => (streaming ? 0 : content.length));
  const [settled, setSettled] = useState(!streaming);
  const holdUntilRef = useRef(0);
  const lastStepRef = useRef(Number.NEGATIVE_INFINITY);
  const target = content.length;
  if (revealed > target) setRevealed(target);
  if (streaming && settled) setSettled(false);
  const shown = Math.min(revealed, target);

  useEffect(() => {
    if (shown >= target) return;
    let frame = 0;
    const tick = () => {
      const now = performance.now();
      if (now < holdUntilRef.current || now - lastStepRef.current < REVEAL_INTERVAL_MS) {
        frame = requestAnimationFrame(tick);
        return;
      }
      lastStepRef.current = now;
      const { next, hold } = nextRevealStep(content, shown);
      if (hold) holdUntilRef.current = now + STREAMING_FADE_MS;
      setRevealed(next);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [content, shown, target]);

  useEffect(() => {
    if (streaming || settled || shown < target) return;
    const timer = setTimeout(() => setSettled(true), STREAMING_FADE_MS);
    return () => clearTimeout(timer);
  }, [streaming, settled, shown, target]);

  return { text: shown >= target ? content : content.slice(0, shown), revealing: !settled };
}
