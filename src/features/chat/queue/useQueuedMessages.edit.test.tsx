import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { resetQueueDispatchForTests } from "./queueDispatch";
import { useQueuedMessages } from "./useQueuedMessages";

vi.mock("../../plugin-workspace/agentBindings", () => ({
  withPluginBindings: (options: unknown) => options,
}));
// 出队前先异步问 Host 是否仍有活动流；这里 Host 始终空闲，只验证编辑闸门。
vi.mock("../../../stores/chatActions/streamActiveGuard", () => ({
  hostThreadBusy: async () => false,
}));

/** 把「问 Host → 出队 → 发送」这串微任务跑完。 */
async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

const THREAD = "thread-edit";
const DRAFT = "half-typed draft";

async function setStreaming(streaming: boolean) {
  act(() =>
    useChatStore.setState({
      streamingByThread: streaming ? { [THREAD]: { turnId: "t", streamId: "s" } } : {},
    } as never),
  );
  await flush();
}

async function setup(contents: string[]) {
  const sendMessage = vi.fn();
  await setStreaming(true);
  const hook = renderHook(() =>
    useQueuedMessages({ threadId: THREAD, blocked: false, sendMessage }),
  );
  act(() => contents.forEach((content) => hook.result.current.enqueue({ content })));
  return { sendMessage, hook };
}

function queued() {
  return useQueuedMessageStore.getState().queueByThread[THREAD] ?? [];
}

function contents() {
  return queued().map((item) => item.options.content);
}

function sent(sendMessage: ReturnType<typeof vi.fn>) {
  return sendMessage.mock.calls.map(([options]) => (options as { content: string }).content);
}

function beginEdit(index: number): string {
  const id = queued()[index].id;
  act(() => useQueuedMessageStore.getState().beginEdit(THREAD, id));
  return id;
}

/** 与 QueuedEditor 保存一致：先写回改后内容，再结束编辑。 */
async function saveEdit(id: string, content: string) {
  act(() => {
    useQueuedMessageStore.getState().updateOptions(THREAD, id, { content });
    useQueuedMessageStore.getState().endEdit(THREAD, id);
  });
  await flush();
}

async function cancelEdit(id: string) {
  act(() => useQueuedMessageStore.getState().endEdit(THREAD, id));
  await flush();
}

beforeEach(() => {
  resetQueueDispatchForTests();
  localStorage.clear();
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  useChatStore.setState({
    errorNoticeByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
  });
});

describe("useQueuedMessages · 编辑中的排队消息", () => {
  it("编辑中本轮结束不发送，保存后立刻发出改后内容且只发一次", async () => {
    const { sendMessage } = await setup(["original"]);
    const id = beginEdit(0);

    await setStreaming(false);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(contents()).toEqual(["original"]);

    await saveEdit(id, "edited");
    expect(sent(sendMessage)).toEqual(["edited"]);
    expect(sent(sendMessage)).not.toContain(DRAFT);
    expect(queued()).toEqual([]);

    // 编辑态的再次跳变不能重复发送。
    act(() => useQueuedMessageStore.getState().beginEdit(THREAD, "gone"));
    act(() => useQueuedMessageStore.getState().endEdit(THREAD, "gone"));
    await flush();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("取消编辑保留原内容，并按顺序接着发", async () => {
    const { sendMessage } = await setup(["first", "second"]);
    const id = beginEdit(0);

    await setStreaming(false);
    expect(sendMessage).not.toHaveBeenCalled();

    await cancelEdit(id);
    expect(sent(sendMessage)).toEqual(["first"]);
    expect(contents()).toEqual(["second"]);

    await setStreaming(true);
    await setStreaming(false);
    expect(sent(sendMessage)).toEqual(["first", "second"]);
  });

  it("编辑第 2 条时第 1 条照常发出，第 2 条及其后续按住", async () => {
    const { sendMessage } = await setup(["first", "second", "third"]);
    const id = beginEdit(1);

    await setStreaming(false);
    expect(sent(sendMessage)).toEqual(["first"]);

    await setStreaming(true);
    await setStreaming(false);
    expect(sent(sendMessage)).toEqual(["first"]);
    expect(contents()).toEqual(["second", "third"]);

    await saveEdit(id, "second v2");
    expect(sent(sendMessage)).toEqual(["first", "second v2"]);
    expect(contents()).toEqual(["third"]);
  });

  it("编辑期间结束编辑若对话仍在生成，不提前发送", async () => {
    const { sendMessage } = await setup(["only"]);
    const id = beginEdit(0);
    await saveEdit(id, "only v2");
    expect(sendMessage).not.toHaveBeenCalled();

    await setStreaming(false);
    expect(sent(sendMessage)).toEqual(["only v2"]);
  });

  it("手动暂停与编辑叠加：编辑结束后仍保持暂停", async () => {
    const { sendMessage } = await setup(["first"]);
    act(() => useQueuedMessageStore.getState().setPaused(THREAD, true));
    const id = beginEdit(0);

    await setStreaming(false);
    await saveEdit(id, "first v2");
    expect(sendMessage).not.toHaveBeenCalled();
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
    expect(contents()).toEqual(["first v2"]);
  });

  it("编辑结束前先手动暂停：保存后不补发", async () => {
    const { sendMessage } = await setup(["first"]);
    const id = beginEdit(0);
    await setStreaming(false);
    act(() => useQueuedMessageStore.getState().setPaused(THREAD, true));

    await saveEdit(id, "first v2");
    expect(sendMessage).not.toHaveBeenCalled();
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
  });

  it("「继续」遇到队首在编辑时不拿原文抢发", async () => {
    const { sendMessage, hook } = await setup(["first"]);
    act(() => useQueuedMessageStore.getState().setPaused(THREAD, true));
    await setStreaming(false);
    const id = beginEdit(0);

    act(() => {
      useQueuedMessageStore.getState().setPaused(THREAD, false);
      hook.result.current.sendNext();
    });
    await flush();
    expect(sendMessage).not.toHaveBeenCalled();

    await saveEdit(id, "first v2");
    expect(sent(sendMessage)).toEqual(["first v2"]);
  });

  it("对编辑中的那一条点发送：按用户主动操作发出队列里的原文，编辑态随之清除", async () => {
    const { sendMessage, hook } = await setup(["first"]);
    const id = beginEdit(0);
    await setStreaming(false);

    act(() => hook.result.current.sendNow(id));
    await flush();
    expect(sent(sendMessage)).toEqual(["first"]);
    expect(useQueuedMessageStore.getState().editingByThread[THREAD]).toBeUndefined();
  });
});
