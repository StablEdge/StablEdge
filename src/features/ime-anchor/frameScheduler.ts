/**
 * 按「帧」而不是固定毫秒排重锚的各步：渲染进程按帧上报文本输入状态（见 `constants.ts`）。
 */
import { IME_FRAME_FALLBACK_MS } from "./constants";

/** 排一帧回调，返回取消函数。测试注入可手动推进的实现。 */
export type FrameScheduler = (callback: () => void) => () => void;

/** 真实窗口的帧调度：有 rAF 用 rAF，否则退回定时器模拟一帧。 */
export function frameSchedulerFor(win: Window): FrameScheduler {
  if (typeof win.requestAnimationFrame === "function") {
    return (callback) => {
      const id = win.requestAnimationFrame(() => callback());
      return () => win.cancelAnimationFrame(id);
    };
  }
  return (callback) => {
    const id = win.setTimeout(callback, IME_FRAME_FALLBACK_MS);
    return () => win.clearTimeout(id);
  };
}

/** 连排 `count` 帧后执行 `callback`（每一帧在上一帧的回调里再排，保证跨过帧边界）。 */
export function afterFrames(
  schedule: FrameScheduler,
  count: number,
  callback: () => void,
): () => void {
  let cancelled = false;
  let cancelCurrent: (() => void) | null = null;
  const step = (left: number) => {
    if (cancelled) return;
    if (left <= 0) {
      callback();
      return;
    }
    cancelCurrent = schedule(() => {
      cancelCurrent = null;
      step(left - 1);
    });
  };
  step(count);
  return () => {
    cancelled = true;
    cancelCurrent?.();
    cancelCurrent = null;
  };
}
