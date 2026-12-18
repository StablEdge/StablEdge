import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { useChatStore } from "./chatStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const listenHostEventMock = vi.hoisted(() => vi.fn(() => Promise.resolve(() => undefined)));
const ensureFreshTokenMock = vi.hoisted(() => vi.fn());
const sidecarFetchMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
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
  SidecarNotReadyError: class extends Error {},
}));

describe("loadMessages 用量环重建（hydrateThreadUsage）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();

    listenHostEventMock.mockResolvedValue(vi.fn());
    ensureFreshTokenMock.mockResolvedValue(undefined);
    // 分页消息 → 空页；AGENT_OUTPUT_LIST → 空数组。
    invokeCmdMock.mockImplementation((cmd: string) => {
      if (cmd === CMD.AGENT_OUTPUT_LIST) return Promise.resolve([]);
      if (cmd === CMD.THREAD_MESSAGES_LOAD_PAGE) {
        return Promise.resolve({
          segmentsJson: "[]",
          hasMore: false,
          minSeqNo: null,
          maxSeqNo: null,
          totalCount: 0,
          revision: 1,
        });
      }
      if (cmd === CMD.THREAD_MESSAGES_LOAD_CHUNK) {
        return Promise.resolve({ segmentsJson: "[]", totalCount: 0, nextOrd: null, revision: 1 });
      }
      return Promise.resolve(undefined);
    });

    useChatStore.setState({
      threads: [],
      activeThreadId: null,
      segmentsByThread: {},
      renderPagesByThread: {},
      hydratedRevisionByThread: {},
      fileOutputsByThread: {},
      contextUsageByThread: {},
      streamingByThread: {},
      isStreaming: false,
      currentStreamingTurnId: null,
      statusText: null,
      _loaded: true,
    });
  });

  it("从 sidecar 对照表回填占用 + 累计", async () => {
    sidecarFetchMock.mockResolvedValue({
      context_tokens: 13000,
      context_window: 200000,
      model_key: "claude-sonnet-4-6",
      cumulative_tokens: 50000,
    });

    await useChatStore.getState().loadMessages("thread-1");

    expect(sidecarFetchMock).toHaveBeenCalledWith("/api/v1/agent/usage/thread-1");
    expect(useChatStore.getState().contextUsageByThread["thread-1"]).toEqual({
      currentSegmentId: "legacy",
      modeSignature: "",
      currentSegment: {
        contextTokens: 13000,
        contextWindow: 200000,
        modelKey: "claude-sonnet-4-6",
        cumulativeTokens: 50000,
      },
      lifetime: {
        contextTokens: 13000,
        contextWindow: 200000,
        modelKey: "claude-sonnet-4-6",
        cumulativeTokens: 50000,
      },
    });
  });

  it("无记录（data: null）时不写入用量态", async () => {
    sidecarFetchMock.mockResolvedValue(null);

    await useChatStore.getState().loadMessages("thread-empty");

    expect(useChatStore.getState().contextUsageByThread["thread-empty"]).toBeUndefined();
  });

  it("已有实时用量态时不被回填覆盖", async () => {
    useChatStore.setState({
      contextUsageByThread: {
        "thread-live": {
          currentSegmentId: "segment-live",
          modeSignature: "agent:lite",
          currentSegment: {
            contextTokens: 99999,
            contextWindow: 200000,
            modelKey: "live-model",
            cumulativeTokens: 99999,
          },
          lifetime: {
            contextTokens: 99999,
            contextWindow: 200000,
            modelKey: "live-model",
            cumulativeTokens: 99999,
          },
        },
      },
    });
    sidecarFetchMock.mockResolvedValue({
      context_tokens: 1,
      context_window: 200000,
      model_key: "stale",
      cumulative_tokens: 1,
    });

    await useChatStore.getState().loadMessages("thread-live");

    // 已有内存态优先，用量接口不应被调用（短路）。
    expect(
      sidecarFetchMock.mock.calls.some(([path]) => String(path).startsWith("/api/v1/agent/usage/")),
    ).toBe(false);
    expect(
      useChatStore.getState().contextUsageByThread["thread-live"].currentSegment.modelKey,
    ).toBe("live-model");
  });

  it("sidecar 失败时静默，不影响消息加载", async () => {
    sidecarFetchMock.mockRejectedValue(new Error("sidecar down"));

    await expect(useChatStore.getState().loadMessages("thread-2")).resolves.toBeUndefined();
    expect(useChatStore.getState().contextUsageByThread["thread-2"]).toBeUndefined();
  });

  it("占用与累计都为 0 时不写入（纯噪声防御）", async () => {
    sidecarFetchMock.mockResolvedValue({
      context_tokens: 0,
      context_window: 200000,
      model_key: "m",
      cumulative_tokens: 0,
    });

    await useChatStore.getState().loadMessages("thread-zero");

    expect(useChatStore.getState().contextUsageByThread["thread-zero"]).toBeUndefined();
  });

  it("按 Host 当前 segment 恢复双口径，lifetime 保留旧 Complex 角色", async () => {
    useChatStore.setState({
      threads: [
        {
          id: "thread-segmented",
          title: "Segmented",
          createdAt: 1,
          updatedAt: 1,
          usageSegmentId: "segment-lite",
          modeSignature: "agent:lite",
        },
      ],
    });
    sidecarFetchMock.mockResolvedValue({
      context_tokens: 700,
      context_window: 200000,
      model_key: "lite",
      cumulative_tokens: 700,
      usage_segment_id: "segment-lite",
      mode_signature: "agent:lite",
      current_segment: {
        context_tokens: 700,
        context_window: 200000,
        model_key: "lite",
        cumulative_tokens: 700,
        usage_segment_id: "segment-lite",
        mode_signature: "agent:lite",
        role_usage: {},
      },
      lifetime: {
        context_tokens: 700,
        context_window: 200000,
        model_key: "lite",
        cumulative_tokens: 10700,
        role_usage: {
          harness_review: {
            context_tokens: 1000,
            cumulative_tokens: 10000,
            model_key: "reviewer",
          },
        },
      },
    });

    await useChatStore.getState().loadMessages("thread-segmented");

    expect(sidecarFetchMock).toHaveBeenCalledWith(
      "/api/v1/agent/usage/thread-segmented?segment_id=segment-lite",
    );
    const usage = useChatStore.getState().contextUsageByThread["thread-segmented"];
    expect(usage.currentSegment.cumulativeTokens).toBe(700);
    expect(usage.currentSegment.roleUsage).toBeUndefined();
    expect(usage.lifetime.cumulativeTokens).toBe(10700);
    expect(usage.lifetime.roleUsage?.harness_review?.cumulativeTokens).toBe(10000);
  });
});
