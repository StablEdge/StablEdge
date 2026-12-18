import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import {
  isThreadOnScreen,
  LONG_THREAD_FLUSH_MS,
  LONG_THREAD_SEGMENTS,
  STREAM_BACKGROUND_FLUSH_MS,
  streamFlushDelay,
} from "./streamFlushWindow";
import type { StreamContext } from "./streamSegments";

function stateOf(partial: Partial<ChatState>): ChatState {
  return { activeThreadId: null, chatGroups: [], ...partial } as unknown as ChatState;
}

function ctxOf(state: ChatState, threadId: string): StreamContext {
  return { threadId, get: () => state } as unknown as StreamContext;
}

describe("streamFlushWindow", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("当前对话与任一分栏的当前标签算在屏幕上", () => {
    const state = stateOf({
      activeThreadId: "a",
      chatGroups: [{ activeId: "b" }, { activeId: null }],
    } as unknown as Partial<ChatState>);
    expect(isThreadOnScreen(state, "a")).toBe(true);
    expect(isThreadOnScreen(state, "b")).toBe(true);
    expect(isThreadOnScreen(state, "c")).toBe(false);
  });

  it("没有分栏数据也不出错", () => {
    const state = { activeThreadId: "a" } as unknown as ChatState;
    expect(isThreadOnScreen(state, "a")).toBe(true);
    expect(isThreadOnScreen(state, "b")).toBe(false);
  });

  it("在屏幕上用前台窗口，否则用后台窗口", () => {
    const state = stateOf({ activeThreadId: "a" });
    expect(streamFlushDelay(ctxOf(state, "a"), 50)).toBe(50);
    expect(streamFlushDelay(ctxOf(state, "b"), 50)).toBe(STREAM_BACKGROUND_FLUSH_MS);
  });

  it("长对话仅放宽前台合帧，不缩短后台或自定义的更长窗口", () => {
    const state = stateOf({
      activeThreadId: "a",
      segmentsByThread: { a: new Array(LONG_THREAD_SEGMENTS), b: [] },
    });
    expect(streamFlushDelay(ctxOf(state, "a"), 50)).toBe(LONG_THREAD_FLUSH_MS);
    expect(streamFlushDelay(ctxOf(state, "b"), 50, "a")).toBe(LONG_THREAD_FLUSH_MS);
    expect(streamFlushDelay(ctxOf(state, "a"), 500)).toBe(500);
    state.activeThreadId = "other";
    expect(streamFlushDelay(ctxOf(state, "a"), 50)).toBe(STREAM_BACKGROUND_FLUSH_MS);
  });

  it("窗口整体不可见时一律按后台处理", () => {
    vi.stubGlobal("document", { visibilityState: "hidden" });
    const state = stateOf({ activeThreadId: "a" });
    expect(isThreadOnScreen(state, "a")).toBe(false);
    expect(streamFlushDelay(ctxOf(state, "a"), 50)).toBe(STREAM_BACKGROUND_FLUSH_MS);
  });
});
