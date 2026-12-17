import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.hoisted(() => ({
  state: {} as Record<string, any>,
  listeners: new Set<(state: Record<string, any>) => void>(),
}));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => chat.state,
    subscribe: (listener: (state: Record<string, any>) => void) => {
      chat.listeners.add(listener);
      return () => chat.listeners.delete(listener);
    },
  },
}));
vi.mock("../plugin-workspace/agentBindings", () => ({
  withPluginBindings: (options: unknown) => options,
}));
vi.mock("./bridgeView", () => ({
  findThread: (id: string) => (id === "t1" ? { id } : undefined),
  queuedFor: () => null,
  FILE_MARKER_GLOBAL_RE: /<file:[^|<>]+\|[^|<>]+\|[^<>]*>/g,
}));

import { useQueuedMessageStore } from "../../stores/queuedMessageStore";
import { FALLBACK_DELAY_MS, handleQueue, resetQueueForTest, watchQueues } from "./bridgeQueue";

const queue = () => useQueuedMessageStore.getState().queueByThread.t1 ?? [];
const emit = () => {
  for (const listener of [...chat.listeners]) listener(chat.state);
};
const enqueue = (content: string) =>
  useQueuedMessageStore.getState().enqueue("t1", { threadId: "t1", content });

let stop: () => void;

beforeEach(() => {
  resetQueueForTest();
  useQueuedMessageStore.getState().clearAll("t1");
  useQueuedMessageStore.getState().setPaused("t1", false);
  chat.state = {
    streamingByThread: { t1: { streamId: "s" } },
    modeTransitioningByThread: {},
    errorNoticeByThread: {},
    sendMessage: vi.fn(),
    stopStreaming: vi.fn((threadId: string) => {
      useQueuedMessageStore.getState().setPaused(threadId, true);
    }),
  };
  stop = watchQueues();
  emit();
});

afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe("queue.edit / queue.remove", () => {
  it("edits and removes a queued message", async () => {
    enqueue("a");
    enqueue("b");
    const [first, second] = queue();
    expect(
      await handleQueue("queue.edit", { conversation_id: "t1", id: first.id, text: "a2" }),
    ).toMatchObject({ ok: true });
    expect(queue()[0].options.content).toBe("a2");
    await handleQueue("queue.remove", { conversation_id: "t1", id: second.id });
    expect(queue().map((item) => item.id)).toEqual([first.id]);
  });

  it("keeps attachments the phone cannot see when editing", async () => {
    enqueue("<file:f1|a b.png|/tmp/a b.png> look");
    await handleQueue("queue.edit", { conversation_id: "t1", id: queue()[0].id, text: "new" });
    expect(queue()[0].options.content).toBe("<file:f1|a b.png|/tmp/a b.png> new");
  });

  it("rejects unknown ids and empty text", async () => {
    enqueue("a");
    expect(await handleQueue("queue.remove", { conversation_id: "t1", id: "x" })).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect(
      await handleQueue("queue.edit", { conversation_id: "t1", id: queue()[0].id, text: " " }),
    ).toMatchObject({ ok: false, code: "bad_request" });
  });
});

describe("queue.insert", () => {
  it("stops the running turn and sends that message once it ends", async () => {
    enqueue("a");
    enqueue("b");
    const second = queue()[1];
    await handleQueue("queue.insert", { conversation_id: "t1", id: second.id });
    expect(chat.state.stopStreaming).toHaveBeenCalledWith("t1", "user_insert");
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
    chat.state.streamingByThread = {};
    emit();
    expect(chat.state.sendMessage).toHaveBeenCalledTimes(1);
    expect(chat.state.sendMessage.mock.calls[0][0].content).toBe("b");
    expect(queue().map((item) => item.options.content)).toEqual(["a"]);
  });

  it("sends right away when the conversation is idle", async () => {
    chat.state.streamingByThread = {};
    enqueue("a");
    await handleQueue("queue.insert", { conversation_id: "t1", id: queue()[0].id });
    expect(chat.state.sendMessage).toHaveBeenCalledTimes(1);
    expect(queue()).toHaveLength(0);
  });
});

describe("fallback dispatch", () => {
  it("sends the head after a turn ends when no desktop tab took it", () => {
    vi.useFakeTimers();
    enqueue("a");
    chat.state.streamingByThread = {};
    emit();
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(FALLBACK_DELAY_MS);
    expect(chat.state.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("leaves it to the desktop tab that already started the next turn", () => {
    vi.useFakeTimers();
    enqueue("a");
    chat.state.streamingByThread = {};
    emit();
    chat.state.streamingByThread = { t1: { streamId: "s2" } };
    vi.advanceTimersByTime(FALLBACK_DELAY_MS);
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
  });

  it("waits through approval / question cards and sends exactly once after the turn", () => {
    vi.useFakeTimers();
    enqueue("a");
    // 卡片挂起期间这一轮仍在流式（streamingByThread 不清），其它字段的变化也会触发订阅
    chat.state = { ...chat.state, pendingApprovalByThread: { t1: { id: "need-1" } } };
    emit();
    chat.state = { ...chat.state, pendingQuestionByThread: { t1: { id: "need-2" } } };
    emit();
    vi.advanceTimersByTime(FALLBACK_DELAY_MS * 3);
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
    expect(queue().map((item) => item.options.content)).toEqual(["a"]);
    // 卡片处理完、这一轮正常结束
    chat.state = { ...chat.state, streamingByThread: {}, pendingApprovalByThread: {} };
    emit();
    emit();
    vi.advanceTimersByTime(FALLBACK_DELAY_MS * 3);
    expect(chat.state.sendMessage).toHaveBeenCalledTimes(1);
    expect(chat.state.sendMessage.mock.calls[0][0].content).toBe("a");
    expect(queue()).toHaveLength(0);
  });

  it("never double-sends when the desktop tab takes the head before the fallback", () => {
    vi.useFakeTimers();
    enqueue("a");
    chat.state.streamingByThread = {};
    emit();
    // 打开着的桌面标签（useQueuedMessages）先取走队首，但新一轮的流式标记还没写上
    const taken = useQueuedMessageStore.getState().take("t1");
    expect(taken?.options.content).toBe("a");
    vi.advanceTimersByTime(FALLBACK_DELAY_MS);
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
  });

  it("never double-sends when the fallback fires before the desktop tab", () => {
    vi.useFakeTimers();
    enqueue("a");
    chat.state.streamingByThread = {};
    emit();
    vi.advanceTimersByTime(FALLBACK_DELAY_MS);
    expect(chat.state.sendMessage).toHaveBeenCalledTimes(1);
    // 标签随后再来取：已经没有了
    expect(useQueuedMessageStore.getState().take("t1")).toBeUndefined();
  });

  it("skips items that are being steered into the running turn", () => {
    vi.useFakeTimers();
    enqueue("steer");
    enqueue("next");
    useQueuedMessageStore.getState().setSteering("t1", queue()[0].id, true);
    chat.state.streamingByThread = {};
    emit();
    vi.advanceTimersByTime(FALLBACK_DELAY_MS);
    expect(chat.state.sendMessage).toHaveBeenCalledTimes(1);
    expect(chat.state.sendMessage.mock.calls[0][0].content).toBe("next");
    expect(queue().map((item) => item.options.content)).toEqual(["steer"]);
  });

  it("does not send when the queue is paused", () => {
    vi.useFakeTimers();
    enqueue("a");
    useQueuedMessageStore.getState().setPaused("t1", true);
    chat.state.streamingByThread = {};
    emit();
    vi.advanceTimersByTime(FALLBACK_DELAY_MS);
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
  });
});
