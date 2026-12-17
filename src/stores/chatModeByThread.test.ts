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
import { DEFAULT_CHAT_MODE, DRAFT_THREAD_MODE_KEY } from "./chatState";
import { modeSignature } from "./chatActions/threadActions";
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

describe("modeByThread 档位记忆", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeCmdMock.mockResolvedValue(undefined);
    listenHostEventMock.mockResolvedValue(vi.fn());
    ensureFreshTokenMock.mockResolvedValue(undefined);
    resetStore();
  });

  it("按 thread 记忆档位，互不影响", async () => {
    useChatStore.setState({
      threads: [
        { id: "thread-1", title: "Thread 1", createdAt: 1, updatedAt: 1, cacheEpoch: 1 },
        { id: "thread-2", title: "Thread 2", createdAt: 1, updatedAt: 1, cacheEpoch: 1 },
      ],
    });
    await useChatStore.getState().setThreadMode("thread-1", "chat");
    await useChatStore.getState().setThreadMode("thread-2", "plan");
    expect(useChatStore.getState().modeByThread["thread-1"]).toBe("chat");
    expect(useChatStore.getState().modeByThread["thread-2"]).toBe("plan");
  });

  it("null thread（空窗口草稿）落在草稿键下", async () => {
    await useChatStore.getState().setThreadMode(null, "chat");
    expect(useChatStore.getState().modeByThread[DRAFT_THREAD_MODE_KEY]).toBe("chat");
  });

  it("未设置档位时回落缺省 agent", () => {
    expect(DEFAULT_CHAT_MODE).toBe("agent");
    expect(useChatStore.getState().modeByThread["thread-1"] ?? DEFAULT_CHAT_MODE).toBe("agent");
  });

  it.each([
    ["agent", "agent:lite"],
    ["complex", "agent:complex"],
    ["chat", "chat"],
    ["plan", "plan"],
  ] as const)("canonical mode signature 与 Sidecar 契约一致：%s", (mode, expected) => {
    expect(modeSignature(mode)).toBe(expected);
  });

  it("重启加载 ThreadInfo 时恢复持久化模式与用量 segment", async () => {
    useChatStore.setState({ _loaded: false });
    invokeCmdMock.mockImplementation((command: string) => {
      if (command === CMD.THREAD_LIST) {
        return Promise.resolve([
          {
            id: "thread-restored",
            title: "Restored",
            created_at: 1,
            updated_at: 2,
            is_pinned: false,
            msg_count: 0,
            token_count: 0,
            summary: null,
            workspace_uuid: null,
            cache_epoch: 3,
            history_trim_fingerprint: "",
            structure_fingerprint: "",
            scope_fingerprint: "",
            usage_segment_id: "segment-complex",
            mode_signature: "agent:complex",
          },
        ]);
      }
      if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) {
        return Promise.resolve({
          segmentsJson: "[]",
          hasMore: false,
          minSeqNo: null,
          maxSeqNo: null,
          totalCount: 0,
          revision: 1,
        });
      }
      if (command === CMD.AGENT_OUTPUT_LIST) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
    sidecarFetchMock.mockResolvedValue(null);

    await useChatStore.getState().loadConversations();

    expect(useChatStore.getState().modeByThread["thread-restored"]).toBe("complex");
    expect(useChatStore.getState().threads[0]).toMatchObject({
      usageSegmentId: "segment-complex",
      modeSignature: "agent:complex",
    });
    expect(sidecarFetchMock).toHaveBeenCalledWith(
      "/api/v1/agent/usage/thread-restored?segment_id=segment-complex",
    );
  });

  it("模式切换只暂存；发送时才建边界，携带旧 epoch 且不提前消费", async () => {
    useChatStore.setState({
      threads: [
        {
          id: "thread-1",
          title: "Thread 1",
          createdAt: 1,
          updatedAt: 1,
          cacheEpoch: 4,
          structureFingerprint: "old",
        },
      ],
    });

    expect(await useChatStore.getState().setThreadMode("thread-1", "chat")).toBe(true);
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(useChatStore.getState().pendingModeBoundaryByThread["thread-1"]).toBeUndefined();
    expect(useChatStore.getState().threads[0].structureFingerprint).toBe("old");
    expect(useChatStore.getState().stagedModeByThread["thread-1"]).toEqual({
      fromMode: "agent",
      abandonConfirmed: false,
    });

    useChatStore.getState().sendMessage({ content: "new mode", chatMode: "chat" });
    const request = await sentRequest();
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.THREAD_UPDATE,
      expect.objectContaining({
        request: expect.objectContaining({
          id: "thread-1",
          structureFingerprint: "",
          cacheMetadata: {
            cache_boundary_pending: expect.stringContaining('"reason":"mode_switch"'),
          },
        }),
      }),
    );
    const boundary = useChatStore.getState().pendingModeBoundaryByThread["thread-1"];
    expect(boundary).toMatchObject({
      baseCacheEpoch: 4,
      modeSignature: "chat",
      fromMode: "agent",
      toMode: "chat",
    });
    expect(useChatStore.getState().threads[0].cacheEpoch).toBe(4);
    expect(useChatStore.getState().stagedModeByThread["thread-1"]).toBeUndefined();
    expect(request).toMatchObject({
      cache_epoch: 4,
      mode_signature: "chat",
      mode_boundary: true,
      usage_segment_id: boundary.usageSegmentId,
    });
    expect(useChatStore.getState().pendingModeBoundaryByThread["thread-1"]).toMatchObject({
      usageSegmentId: boundary.usageSegmentId,
      requestStreamId: expect.stringMatching(/^stream-/),
    });
  });

  it("Complex 切 Lite 发送前保留用量环，发送时才清空当前段并保留 lifetime", async () => {
    useChatStore.setState({
      modeByThread: { "thread-1": "complex" },
      contextUsageByThread: {
        "thread-1": {
          currentSegmentId: "segment-complex",
          modeSignature: "agent:complex",
          currentSegment: {
            contextTokens: 9000,
            contextWindow: 200000,
            modelKey: "executor",
            cumulativeTokens: 12000,
            roleUsage: {
              harness_review: {
                contextTokens: 1000,
                cumulativeTokens: 1000,
                modelKey: "reviewer",
              },
            },
          },
          lifetime: {
            contextTokens: 9000,
            contextWindow: 200000,
            modelKey: "executor",
            cumulativeTokens: 12000,
            roleUsage: {
              harness_review: {
                contextTokens: 1000,
                cumulativeTokens: 1000,
                modelKey: "reviewer",
              },
            },
          },
        },
      },
    });

    const before = useChatStore.getState().contextUsageByThread["thread-1"];
    expect(await useChatStore.getState().setThreadMode("thread-1", "agent")).toBe(true);
    expect(useChatStore.getState().contextUsageByThread["thread-1"]).toBe(before);

    useChatStore.getState().sendMessage({ content: "lite", chatMode: "agent" });
    await sentRequest();
    const boundary = useChatStore.getState().pendingModeBoundaryByThread["thread-1"];
    const usage = useChatStore.getState().contextUsageByThread["thread-1"];
    expect(usage).toEqual({
      currentSegmentId: boundary.usageSegmentId,
      modeSignature: "agent:lite",
      currentSegment: {
        contextTokens: 0,
        contextWindow: 0,
        modelKey: "",
        cumulativeTokens: 0,
      },
      lifetime: expect.objectContaining({
        cumulativeTokens: 12000,
        roleUsage: expect.objectContaining({
          harness_review: expect.objectContaining({ cumulativeTokens: 1000 }),
        }),
      }),
    });
    expect(useChatStore.getState().threads[0]).toMatchObject({
      usageSegmentId: boundary.usageSegmentId,
      modeSignature: "agent:lite",
    });
  });

  it("请求在权威事件前失败时保留 pending 供重试", async () => {
    useChatStore.setState({
      threads: [
        {
          id: "thread-1",
          title: "Thread 1",
          createdAt: 1,
          updatedAt: 1,
          cacheEpoch: 3,
        },
      ],
    });
    await useChatStore.getState().setThreadMode("thread-1", "plan");
    // 宿主拿不出可用凭据时，流根本不该建立：pending 边界必须留着供用户重试。
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.CREDENTIAL_TOKEN_ENSURE) throw new Error("offline");
      return undefined;
    });

    useChatStore.getState().sendMessage({ content: "retry me", chatMode: "plan" });

    await vi.waitFor(() =>
      expect(useChatStore.getState().streamingByThread["thread-1"]).toBeUndefined(),
    );
    expect(useChatStore.getState().pendingModeBoundaryByThread["thread-1"]).toMatchObject({
      baseCacheEpoch: 3,
      modeSignature: "plan",
    });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.AGENT_SEND_MESSAGE, expect.anything());
  });
});
