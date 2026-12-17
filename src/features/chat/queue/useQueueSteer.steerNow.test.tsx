/**
 * 输入框 Ctrl/⌘+Enter 的「入队后立即插话」（0046）：`useQueuedMessages.enqueue(options, true)`。
 * 能插话的直接静默投递，不能插话的（带附件、任务档）留在队列按普通排队；都不打断当前生成。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { useQueuedMessages } from "./useQueuedMessages";

const invokeState = vi.hoisted(() => ({ invokeCmd: vi.fn() }));
// 部分替换：保留真实导出，其他模块在加载时用到的导出（如 onThreadSaveFailed）不会缺失。
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  ...invokeState,
}));
vi.mock("../../plugin-workspace/agentBindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plugin-workspace/agentBindings")>()),
  withPluginBindings: (options: unknown) => options,
}));
vi.mock("../../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));

const THREAD = "thread-1";
const invokeCmd = invokeState.invokeCmd;

function setup(streaming: boolean) {
  const sendMessage = vi.fn();
  const stopStreaming = vi.fn();
  useChatStore.setState({ stopStreaming } as never);
  act(() =>
    useChatStore.setState({
      streamingByThread: streaming ? { [THREAD]: { turnId: "t", streamId: "s" } } : {},
    } as never),
  );
  const hook = renderHook(() =>
    useQueuedMessages({ threadId: THREAD, blocked: false, sendMessage }),
  );
  return { sendMessage, stopStreaming, hook };
}

function steering(id: string): boolean {
  return Boolean(useQueuedMessageStore.getState().steeringByThread[THREAD]?.[id]);
}

function queuedIds(): string[] {
  return (useQueuedMessageStore.getState().queueByThread[THREAD] ?? []).map((item) => item.id);
}

beforeEach(() => {
  invokeCmd.mockReset();
  localStorage.clear();
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  useChatStore.setState({
    errorNoticeByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
    modeByThread: {},
    segmentsByThread: { [THREAD]: [] },
  } as never);
});

describe("useQueuedMessages.enqueue 立即插话（输入框 Ctrl/⌘+Enter，0046）", () => {
  it("生成中入队后立即对这一条静默插话，不打断生成", async () => {
    invokeCmd.mockResolvedValue({ accepted: true, outcome: "accepted" });
    const { hook, stopStreaming, sendMessage } = setup(true);

    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "顺便查下日志" }, true));

    const [id] = queuedIds();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_THREAD_STEER, {
      threadId: THREAD,
      steerId: id,
      text: "顺便查下日志",
    });
    expect(steering(id)).toBe(true);
    expect(stopStreaming).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledTimes(1));
  });

  it("不能插话的消息（带附件）留在队列里按普通排队，不停止当前生成", () => {
    const { hook, stopStreaming } = setup(true);

    act(() =>
      hook.result.current.enqueue(
        { threadId: THREAD, content: "看图", imageAttachments: [{ id: "img" } as never] },
        true,
      ),
    );

    const [id] = queuedIds();
    expect(id).toBeDefined();
    expect(steering(id)).toBe(false);
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(stopStreaming).not.toHaveBeenCalled();
  });

  it("任务档对话不能插话：留在队列，不停止", () => {
    const { hook, stopStreaming } = setup(true);
    act(() => useChatStore.setState({ modeByThread: { [THREAD]: "task" } } as never));

    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "任务中插一句" }, true));

    expect(queuedIds()).toHaveLength(1);
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(stopStreaming).not.toHaveBeenCalled();
  });

  it("普通入队（Enter）不插话", () => {
    const { hook } = setup(true);

    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "轮末再发" }));

    expect(queuedIds()).toHaveLength(1);
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
