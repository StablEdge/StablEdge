import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn() },
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: class CommandError extends Error {
    static is(): boolean {
      return false;
    }
  },
}));
vi.mock("../chatPersistence", () => ({
  saveThreadNow: vi.fn(),
  scheduleSave: vi.fn(),
}));
vi.mock("./streamRecovery", () => ({
  attachStreamListener: vi.fn(() => new Promise<void>(() => {})),
  detachStream: vi.fn(),
  requestAbortStream: vi.fn(),
  recoverHostActiveStreams: vi.fn(),
}));
const dispatchAgentMessageMock = vi.hoisted(() => vi.fn());
vi.mock("./sendDispatch", () => ({
  dispatchAgentMessage: dispatchAgentMessageMock,
}));

import { useModelStore } from "../modelStore";
import { createSendActions } from "./sendActions";

function makeState(activeThreadId: string) {
  const state: any = {
    activeThreadId,
    segmentsByThread: { t1: [], t2: [] },
    streamingByThread: {},
    errorNoticeByThread: {},
    isStreaming: false,
    currentStreamingTurnId: null,
    statusTextByThread: {},
    statusText: null,
    threads: [
      { id: "t1", title: "a", createdAt: 1, updatedAt: 1 },
      { id: "t2", title: "b", createdAt: 1, updatedAt: 1 },
    ],
    createThread: vi.fn(),
  };
  const set = (update: any) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  return { state, set };
}

function sentModelKey(): string | undefined {
  expect(dispatchAgentMessageMock).toHaveBeenCalledTimes(1);
  const context = dispatchAgentMessageMock.mock.calls[0]?.[0] as {
    message?: { modelKey?: string };
  };
  return context?.message?.modelKey;
}

describe("sendMessage resolves the model per target thread", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    invokeCmdMock.mockResolvedValue({});
    dispatchAgentMessageMock.mockClear();
    useModelStore.setState({
      models: [
        { key: "claude", label: "Claude", displayName: "Claude" },
        { key: "qwen", label: "Qwen", displayName: "Qwen" },
      ],
      selectedModelKey: "claude",
      enableThinking: true,
      modelByThread: { t2: "qwen" },
      thinkingByThread: {},
    });
  });

  it("uses the target thread's pinned model even when another tab is active", () => {
    const { state, set } = makeState("t1");
    createSendActions(set, () => state).sendMessage({ threadId: "t2", content: "hi" });

    expect(sentModelKey()).toBe("qwen");
  });

  it("主动压缩不写用户段、不改标题，并把 compactOnly 交给下发", () => {
    const { state, set } = makeState("t1");
    createSendActions(set, () => state).sendMessage({
      threadId: "t1",
      content: "",
      compactOnly: true,
    });

    expect(dispatchAgentMessageMock).toHaveBeenCalledTimes(1);
    const context = dispatchAgentMessageMock.mock.calls[0]?.[0] as {
      message: { compactOnly?: boolean };
    };
    expect(context.message.compactOnly).toBe(true);
    const segments = state.segmentsByThread.t1 as Array<{ role: string; segType: string }>;
    expect(segments.some((segment) => segment.role === "user")).toBe(false);
    expect(segments.map((segment) => segment.segType)).toEqual(["assistant_final"]);
    expect(state.threads[0].title).toBe("a");
  });

  it("主动压缩与续跑不能同时使用", () => {
    const { state, set } = makeState("t1");
    createSendActions(set, () => state).sendMessage({
      threadId: "t1",
      content: "",
      compactOnly: true,
      resume: true,
    });
    expect(dispatchAgentMessageMock).not.toHaveBeenCalled();
  });

  it("falls back to the last-used default for a thread without a record and pins it", () => {
    const { state, set } = makeState("t1");
    createSendActions(set, () => state).sendMessage({ threadId: "t1", content: "hi" });

    expect(sentModelKey()).toBe("claude");
    expect(useModelStore.getState().modelByThread.t1).toBe("claude");
    // 另一条对话的记录不受影响。
    expect(useModelStore.getState().modelByThread.t2).toBe("qwen");
  });
});
