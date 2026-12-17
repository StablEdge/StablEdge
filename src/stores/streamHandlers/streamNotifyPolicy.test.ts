// @vitest-environment jsdom
/**
 * 流帧分发的通知策略（Q-286 1c）：看不见的对话的帧暂缓通知，看得见的照常；紧急帧（审批、提问、
 * 终止…）不暂缓，并先把积压的通知发出去；被单独看着的子线程算看得见；窗口隐藏时一律算看不见。
 * 暂缓默认关闭，本文件自己开关。
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { create } from "zustand";
import { SSE_AGENT_EVENT, SSE_TYPE_DONE } from "../../platform/events";
import type { ChatState } from "../chatState";
import {
  setChatNotifyHoldEnabled,
  STREAM_BACKGROUND_NOTIFY_MS,
  withNotifyHold,
} from "../chatNotifyHold";
import { resetWatchedThreadsForTest, watchThreadOnScreen } from "./streamFlushWindow";
import { URGENT_STREAM_EVENT_TYPES, withStreamNotifyPolicy } from "./streamNotifyPolicy";
import type { StreamContext } from "./streamSegments";

interface FakeChat {
  activeThreadId: string | null;
  chatGroups: Array<{ activeId: string | null }>;
  marks: string[];
}

const FG = "thread-fg";
const BG = "thread-bg";

const store = create<FakeChat>()(
  withNotifyHold((): FakeChat => ({ activeThreadId: FG, chatGroups: [], marks: [] })),
);

function ctxOf(threadId: string): StreamContext {
  return {
    threadId,
    assistantTurnId: "turn-1",
    get: () => store.getState() as unknown as ChatState,
    set: store.setState as unknown as StreamContext["set"],
    scheduleSave: vi.fn(),
  };
}

const mark = (label: string) => () => store.setState((s) => ({ marks: [...s.marks, label] }));

function frame(type: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type, ...extra };
}

function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { value, configurable: true });
}

let listener: Mock<(state: FakeChat, previous: FakeChat) => void>;
let unsubscribe: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility("visible");
  store.setState({ activeThreadId: FG, chatGroups: [], marks: [] });
  setChatNotifyHoldEnabled(true);
  listener = vi.fn<(state: FakeChat, previous: FakeChat) => void>();
  unsubscribe = store.subscribe(listener);
});

afterEach(() => {
  unsubscribe();
  setChatNotifyHoldEnabled(false);
  resetWatchedThreadsForTest();
  setVisibility("visible");
  vi.useRealTimers();
});

describe("看不见的对话", () => {
  it("帧照常写 store，订阅者到点才收到一次", () => {
    withStreamNotifyPolicy(frame(SSE_AGENT_EVENT.TOOL_START), ctxOf(BG), mark("a"));
    withStreamNotifyPolicy(frame(SSE_AGENT_EVENT.TOOL_RESULT), ctxOf(BG), mark("b"));
    expect(store.getState().marks).toEqual(["a", "b"]);
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(STREAM_BACKGROUND_NOTIFY_MS);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][1].marks).toEqual([]);
  });

  it("后台对话的审批帧零延迟，并先把积压的通知发出去", () => {
    withStreamNotifyPolicy(frame(SSE_AGENT_EVENT.TOOL_START), ctxOf(BG), mark("a"));
    withStreamNotifyPolicy(
      frame(SSE_AGENT_EVENT.TOOL_PERMISSION_REQUEST),
      ctxOf(BG),
      mark("approval"),
    );
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener.mock.calls[1][0].marks).toEqual(["a", "approval"]);
    vi.advanceTimersByTime(STREAM_BACKGROUND_NOTIFY_MS);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it.each([...URGENT_STREAM_EVENT_TYPES])("紧急帧 %s 不暂缓", (type) => {
    withStreamNotifyPolicy(frame(type), ctxOf(BG), mark(type));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("紧急集合覆盖审批、提问、确认、子代理收尾与终止", () => {
    for (const type of [
      SSE_AGENT_EVENT.TOOL_PERMISSION_REQUEST,
      SSE_AGENT_EVENT.ASK_USER_QUESTION,
      SSE_AGENT_EVENT.AWAIT_USER_CONFIRM,
      SSE_AGENT_EVENT.MCP_APPROVAL_RELEASED,
      SSE_AGENT_EVENT.WORKER_STATE,
      SSE_AGENT_EVENT.WORKER_DONE,
      SSE_AGENT_EVENT.MIDROUND_DELIVERY_APPLIED,
      SSE_TYPE_DONE,
    ]) {
      expect(URGENT_STREAM_EVENT_TYPES.has(type)).toBe(true);
    }
  });
});

describe("看得见的对话", () => {
  it("当前对话的帧立刻通知", () => {
    withStreamNotifyPolicy(frame(SSE_AGENT_EVENT.TOOL_START), ctxOf(FG), mark("a"));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("其他分栏的当前标签也算看得见", () => {
    store.setState({ chatGroups: [{ activeId: BG }] });
    listener.mockClear();
    withStreamNotifyPolicy(frame(SSE_AGENT_EVENT.TOOL_START), ctxOf(BG), mark("a"));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("被单独看着的子线程：worker 帧立刻通知；注销后回到暂缓", () => {
    const release = watchThreadOnScreen("subagent-w1");
    const workerFrame = frame(SSE_AGENT_EVENT.WORKER_TOOL_START, { worker_id: "w1" });
    withStreamNotifyPolicy(workerFrame, ctxOf(BG), mark("a"));
    expect(listener).toHaveBeenCalledTimes(1);
    release();
    withStreamNotifyPolicy(workerFrame, ctxOf(BG), mark("b"));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("窗口隐藏时当前对话也暂缓", () => {
    setVisibility("hidden");
    withStreamNotifyPolicy(frame(SSE_AGENT_EVENT.TOOL_START), ctxOf(FG), mark("a"));
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(STREAM_BACKGROUND_NOTIFY_MS);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
