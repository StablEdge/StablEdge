/**
 * ime-anchor 测试共用：用（假）定时器模拟帧，按帧推进重锚的各步。只给测试 import。
 */
import { act } from "@testing-library/react";
import { vi } from "vitest";
import { IME_REANCHOR_GAP_FRAMES, IME_REANCHOR_TRIGGER_FRAMES } from "./constants";
import type { FrameScheduler } from "./frameScheduler";
import type { WindowFocusSource } from "./imeReanchor";

/** 测试里一帧的时长。 */
export const TEST_FRAME_MS = 16;

/** 基于定时器的帧调度：配合 `vi.useFakeTimers()`，`elapseFrames(1)` 恰好推进一帧。 */
export const timerFrames: FrameScheduler = (callback) => {
  const id = setTimeout(callback, TEST_FRAME_MS);
  return () => clearTimeout(id);
};

/** 手动推进的帧调度：不推就永远不到下一帧，用来证明某一步只按帧、不按毫秒。 */
export function createManualFrames(): {
  schedule: FrameScheduler;
  /** 执行当前已排的这一帧（期间新排的留到下一帧）。 */
  flush: () => void;
  pending: () => number;
} {
  const queue: Array<() => void> = [];
  return {
    schedule: (callback) => {
      queue.push(callback);
      return () => {
        const index = queue.indexOf(callback);
        if (index >= 0) queue.splice(index, 1);
      };
    },
    flush: () => {
      const batch = queue.splice(0);
      act(() => {
        for (const callback of batch) callback();
      });
    },
    pending: () => queue.length,
  };
}

export function elapse(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

export function elapseFrames(count: number): void {
  for (let i = 0; i < count; i += 1) elapse(TEST_FRAME_MS);
}

/** 触发之后、blur 之前要等的帧。 */
export function elapseTrigger(): void {
  elapseFrames(IME_REANCHOR_TRIGGER_FRAMES);
}

/** blur 之后、focus 回来之前的间隔。 */
export function elapseGap(): void {
  elapseFrames(IME_REANCHOR_GAP_FRAMES);
}

/** 渲染进程拿到焦点：派发 window 级 `focus`（WebView2 在 MoveFocus / 点击获焦后派发）。 */
export function pageFocus(win: Window = window): void {
  act(() => {
    win.dispatchEvent(new FocusEvent("focus"));
  });
}

export function pageBlur(win: Window = window): void {
  act(() => {
    win.dispatchEvent(new FocusEvent("blur"));
  });
}

/** 可手动推送的宿主窗口焦点来源（模拟 tauri `onFocusChanged`）。 */
export function createNativeFocus(): {
  source: WindowFocusSource;
  emit: (focused: boolean) => void;
} {
  let listener: ((focused: boolean) => void) | null = null;
  return {
    source: (next) => {
      listener = next;
      return Promise.resolve(() => {
        listener = null;
      });
    },
    emit: (focused) => {
      act(() => listener?.(focused));
    },
  };
}

export function makeTextarea(value = "你好世界"): HTMLTextAreaElement {
  const el = document.createElement("textarea");
  el.value = value;
  document.body.appendChild(el);
  el.focus();
  return el;
}
