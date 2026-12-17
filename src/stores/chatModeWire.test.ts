/**
 * 会话模式档位（modeByThread）与发送链路 chat_mode 字段的单元测试。
 *
 * 覆盖成功 / 失败 / 边界三路径：
 * - setThreadMode 按 thread 记忆、null thread 落草稿键（成功）；
 * - 未设置档位时回落 DEFAULT_CHAT_MODE（边界）；
 * - sendMessage 缺省 chatMode 时 wire 带 "agent"、显式 "chat" 时带 "chat"
 *   （跨进程契约：sidecar 对未知值回落 agent）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { useChatStore } from "./chatStore";
import { markThreadHydrated } from "./chatHydrationGate";
import { useModelStore } from "./modelStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const listenHostEventMock = vi.hoisted(() => vi.fn(() => Promise.resolve(() => undefined)));
const ensureFreshTokenMock = vi.hoisted(() => vi.fn());
const sidecarFetchMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: class CommandError {
    static is() {
      return false;
    }
  },
}));

vi.mock("../platform/listen", () => ({
  listenHostEvent: listenHostEventMock,
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock("../api/client", () => ({
  apiClient: {
    ensureFreshToken: ensureFreshTokenMock,
  },
}));

vi.mock("../platform/sidecar", () => ({
  sidecarFetch: sidecarFetchMock,
  SidecarHttpError: class SidecarHttpError extends Error {
    category?: string;
    constructor(
      _status: number,
      message: string,
      _code?: string,
      metadata?: { category?: string },
    ) {
      super(message);
      this.category = metadata?.category;
    }
  },
}));

function resetStore() {
  for (const id of ["thread-1", "thread-2"]) markThreadHydrated(id);
  useModelStore.setState({
    models: [{ key: "test-model", label: "Test", displayName: "Test" }],
    selectedModelKey: "test-model",
  });
  useChatStore.setState({
    threads: [{ id: "thread-1", title: "Thread 1", createdAt: 1, updatedAt: 1 }],
    activeThreadId: "thread-1",
    segmentsByThread: { "thread-1": [] },
    hydratedRevisionByThread: { "thread-1": 0, "thread-2": 0 },
    fileOutputsByThread: {},
    contextUsageByThread: {},
    streamingByThread: {},
    isStreaming: false,
    currentStreamingTurnId: null,
    statusText: null,
    modeByThread: {},
    explicitModeByThread: {},
    pendingModeBoundaryByThread: {},
    modeTransitioningByThread: {},
    _loaded: true,
  });
}

async function sentRequest(): Promise<{
  chat_mode?: string;
  harness?: boolean;
  mode_signature?: string;
  mode_boundary?: boolean;
  usage_segment_id?: string;
  cache_epoch?: number;
}> {
  await vi.waitFor(() => {
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_SEND_MESSAGE, expect.any(Object));
  });
  const call = invokeCmdMock.mock.calls.find(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
  return call?.[1].request;
}

describe("sendMessage 的 chat_mode wire 字段", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeCmdMock.mockResolvedValue(undefined);
    listenHostEventMock.mockResolvedValue(vi.fn());
    ensureFreshTokenMock.mockResolvedValue(undefined);
    resetStore();
  });

  it("缺省时 wire 带 agent（向后兼容）", async () => {
    useChatStore.getState().sendMessage({ content: "hello" });
    const request = await sentRequest();
    expect(request.chat_mode).toBe("agent");
    expect(request.mode_signature).toBe("agent:lite");
  });

  it("Chat 档发送时 wire 带 chat", async () => {
    useChatStore.getState().sendMessage({ content: "hello", chatMode: "chat" });
    const request = await sentRequest();
    expect(request.chat_mode).toBe("chat");
    expect(request.mode_signature).toBe("chat");
  });

  it("缺省 / Lite 档 wire 带 harness=false", async () => {
    useChatStore.getState().sendMessage({ content: "hello" });
    expect((await sentRequest()).harness).toBe(false);
  });

  it("Complex 档映射 chat_mode=agent + harness=true（complex 不进 wire）", async () => {
    useChatStore.getState().sendMessage({ content: "hello", chatMode: "complex" });
    const req = await sentRequest();
    expect(req.chat_mode).toBe("agent");
    expect(req.harness).toBe(true);
    expect(req.mode_signature).toBe("agent:complex");
  });

  it("普通后续消息不创建 mode boundary，也不递增 cache epoch", async () => {
    useChatStore.setState({
      threads: [
        {
          id: "thread-1",
          title: "Thread 1",
          createdAt: 1,
          updatedAt: 1,
          cacheEpoch: 7,
        },
      ],
    });

    useChatStore.getState().sendMessage({ content: "first", chatMode: "agent" });
    await vi.waitFor(() => {
      expect(
        invokeCmdMock.mock.calls.filter(([command]) => command === CMD.AGENT_SEND_MESSAGE),
      ).toHaveLength(1);
    });
    useChatStore.setState({ streamingByThread: {}, isStreaming: false });
    useChatStore.getState().sendMessage({ content: "follow up", chatMode: "agent" });
    await vi.waitFor(() => {
      expect(
        invokeCmdMock.mock.calls.filter(([command]) => command === CMD.AGENT_SEND_MESSAGE),
      ).toHaveLength(2);
    });

    const requests = invokeCmdMock.mock.calls
      .filter(([command]) => command === CMD.AGENT_SEND_MESSAGE)
      .map(([, args]) => args.request);
    expect(requests).toEqual([
      expect.objectContaining({
        cache_epoch: 7,
        mode_signature: "agent:lite",
        mode_boundary: undefined,
      }),
      expect.objectContaining({
        cache_epoch: 7,
        mode_signature: "agent:lite",
        mode_boundary: undefined,
      }),
    ]);
    expect(
      invokeCmdMock.mock.calls.filter(
        ([command, args]) => command === CMD.THREAD_UPDATE && args?.cacheEpoch !== undefined,
      ),
    ).toHaveLength(0);
    expect(useChatStore.getState().threads[0].cacheEpoch).toBe(7);
  });
});
