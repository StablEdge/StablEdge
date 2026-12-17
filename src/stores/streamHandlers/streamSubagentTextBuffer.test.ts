/**
 * 主对话流里子代理正文 / 思考增量合帧（Q-286 1c）：连续同类增量合成一段、保持到达顺序；
 * 窗口按父对话 / 子线程是否在屏幕上区分；被冲刷时立刻写出。另含「单独看着的线程」登记的引用计数。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import {
  isThreadOnScreen,
  resetWatchedThreadsForTest,
  STREAM_BACKGROUND_FLUSH_MS,
  watchThreadOnScreen,
} from "./streamFlushWindow";
import type { StreamContext } from "./streamSegments";
import {
  bufferSubagentFrame,
  flushSubagentText,
  STREAM_SUBAGENT_TEXT_FLUSH_MS,
  subagentFrameThreadId,
  type SubagentTextWriter,
} from "./streamSubagentTextBuffer";

const PARENT = "thread-parent";
const state = { activeThreadId: PARENT, chatGroups: [] } as unknown as ChatState;

function ctxOf(threadId = PARENT): StreamContext {
  return {
    threadId,
    assistantTurnId: "turn-1",
    get: () => state,
    set: vi.fn(),
    scheduleSave: vi.fn(),
  };
}

const token = (workerId: string, content: string) => ({ worker_id: workerId, content });

let writer: ReturnType<typeof vi.fn> & SubagentTextWriter;
const written = () => writer.mock.calls.map(([, sub, , segType, text]) => [sub, segType, text]);

beforeEach(() => {
  vi.useFakeTimers();
  writer = vi.fn() as ReturnType<typeof vi.fn> & SubagentTextWriter;
  (state as { activeThreadId: string | null }).activeThreadId = PARENT;
});

afterEach(() => {
  flushSubagentText(PARENT);
  flushSubagentText("thread-other");
  resetWatchedThreadsForTest();
  vi.useRealTimers();
});

describe("子代理增量合帧", () => {
  it("连续同类增量合成一段，换类型或换 worker 另起，顺序不变", () => {
    const ctx = ctxOf();
    bufferSubagentFrame(token("w1", "想一"), ctx, "thinking", writer);
    bufferSubagentFrame(token("w1", "想二"), ctx, "thinking", writer);
    bufferSubagentFrame(token("w1", "答一"), ctx, "assistant_final", writer);
    bufferSubagentFrame(token("w2", "B"), ctx, "assistant_final", writer);
    bufferSubagentFrame(token("w1", "答二"), ctx, "assistant_final", writer);
    expect(writer).not.toHaveBeenCalled();

    flushSubagentText(PARENT);
    expect(written()).toEqual([
      ["subagent-w1", "thinking", "想一想二"],
      ["subagent-w1", "assistant_final", "答一"],
      ["subagent-w2", "assistant_final", "B"],
      ["subagent-w1", "assistant_final", "答二"],
    ]);
    flushSubagentText(PARENT);
    expect(writer).toHaveBeenCalledTimes(4);
  });

  it("复用实例的帧写进 instance_thread_id", () => {
    expect(subagentFrameThreadId({ instance_thread_id: "inst-1" }, "w1")).toBe("inst-1");
    expect(subagentFrameThreadId({}, "w1")).toBe("subagent-w1");
  });

  it("空内容或没有 worker_id 的帧忽略", () => {
    const ctx = ctxOf();
    bufferSubagentFrame({ worker_id: "w1", content: "" }, ctx, "thinking", writer);
    bufferSubagentFrame({ content: "x" }, ctx, "thinking", writer);
    flushSubagentText(PARENT);
    expect(writer).not.toHaveBeenCalled();
  });

  it("父对话在屏幕上：50 ms 窗口", () => {
    bufferSubagentFrame(token("w1", "a"), ctxOf(), "assistant_final", writer);
    vi.advanceTimersByTime(STREAM_SUBAGENT_TEXT_FLUSH_MS);
    expect(writer).toHaveBeenCalledTimes(1);
  });

  it("父对话看不见：后台窗口；子线程被单独看着时回到 50 ms", () => {
    (state as { activeThreadId: string | null }).activeThreadId = "thread-elsewhere";
    bufferSubagentFrame(token("w1", "a"), ctxOf(), "assistant_final", writer);
    vi.advanceTimersByTime(STREAM_SUBAGENT_TEXT_FLUSH_MS);
    expect(writer).not.toHaveBeenCalled();
    vi.advanceTimersByTime(STREAM_BACKGROUND_FLUSH_MS - STREAM_SUBAGENT_TEXT_FLUSH_MS);
    expect(writer).toHaveBeenCalledTimes(1);

    const release = watchThreadOnScreen("subagent-w1");
    bufferSubagentFrame(token("w1", "b"), ctxOf(), "assistant_final", writer);
    vi.advanceTimersByTime(STREAM_SUBAGENT_TEXT_FLUSH_MS);
    expect(writer).toHaveBeenCalledTimes(2);
    release();
  });

  it("换了监听上下文（新一轮）先写完旧的", () => {
    bufferSubagentFrame(token("w1", "旧"), ctxOf(), "assistant_final", writer);
    bufferSubagentFrame(token("w1", "新"), ctxOf(), "assistant_final", writer);
    expect(written()).toEqual([["subagent-w1", "assistant_final", "旧"]]);
  });

  it("按父对话隔离：冲刷一个不影响另一个", () => {
    bufferSubagentFrame(token("w1", "a"), ctxOf(), "assistant_final", writer);
    bufferSubagentFrame(token("w9", "z"), ctxOf("thread-other"), "assistant_final", writer);
    flushSubagentText(PARENT);
    expect(written()).toEqual([["subagent-w1", "assistant_final", "a"]]);
  });
});

describe("单独看着的线程按引用计数登记", () => {
  const view = { activeThreadId: null, chatGroups: [] } as unknown as ChatState;

  it("两处在看时卸载一处仍算看得见，全部卸载才算看不见", () => {
    const first = watchThreadOnScreen("subagent-w1");
    const second = watchThreadOnScreen("subagent-w1");
    expect(isThreadOnScreen(view, "subagent-w1")).toBe(true);
    first();
    expect(isThreadOnScreen(view, "subagent-w1")).toBe(true);
    second();
    expect(isThreadOnScreen(view, "subagent-w1")).toBe(false);
  });

  it("同一个注销函数重复调用只减一次", () => {
    const first = watchThreadOnScreen("subagent-w1");
    const second = watchThreadOnScreen("subagent-w1");
    first();
    first();
    expect(isThreadOnScreen(view, "subagent-w1")).toBe(true);
    second();
    expect(isThreadOnScreen(view, "subagent-w1")).toBe(false);
  });
});
