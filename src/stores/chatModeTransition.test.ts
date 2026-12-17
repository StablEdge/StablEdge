/**
 * 模式切换"暂存到发送才生效"的单元测试。
 *
 * - 点选只改 modeByThread：不打断在途流、不动缓存指纹与用量环、不落盘边界；
 * - 切回原模式撤销暂存；
 * - 离开进行中的 Complex：点选时确认，真正放弃推迟到发送；
 * - 发送时放弃失败则中止本次发送并保留暂存；边界落盘失败不阻断发送。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { SidecarHttpError } from "../platform/sidecar";
import { useChatStore } from "./chatStore";
import { markThreadHydrated } from "./chatHydrationGate";
import { useModelStore } from "./modelStore";
import { MODE_SWITCH_ERROR_CODE } from "./chatActions/threadModeAction";
import type { ChatSegment } from "../entities/chat/types";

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

const USAGE = {
  currentSegmentId: "segment-old",
  modeSignature: "agent:complex",
  currentSegment: {
    contextTokens: 9000,
    contextWindow: 200000,
    modelKey: "m",
    cumulativeTokens: 1,
  },
  lifetime: { contextTokens: 9000, contextWindow: 200000, modelKey: "m", cumulativeTokens: 1 },
};

function activePlanSegment(planId = "plan-1"): ChatSegment {
  return {
    id: "plan-segment",
    threadId: "thread-1",
    turnId: "turn-1",
    seqNo: 1,
    createdAt: 1,
    role: "assistant",
    segType: "plan",
    content: "",
    metadata: {
      plan: {
        plan_id: planId,
        title: "Active",
        summary: "",
        todos: [],
        harnessResume: {
          schemaVersion: 1,
          planId,
          revision: 3,
          lifecycle: "active",
          resumable: true,
          interrupted: false,
          currentTodoIndex: 0,
        },
      },
    },
  };
}

function resetStore() {
  markThreadHydrated("thread-1");
  useModelStore.setState({
    models: [{ key: "test-model", label: "Test", displayName: "Test" }],
    selectedModelKey: "test-model",
  });
  useChatStore.setState({
    threads: [
      {
        id: "thread-1",
        title: "Thread 1",
        createdAt: 1,
        updatedAt: 1,
        cacheEpoch: 2,
        structureFingerprint: "old",
      },
    ],
    activeThreadId: "thread-1",
    segmentsByThread: { "thread-1": [] },
    hydratedRevisionByThread: { "thread-1": 0 },
    fileOutputsByThread: {},
    contextUsageByThread: {},
    errorNoticeByThread: {},
    streamingByThread: {},
    isStreaming: false,
    currentStreamingTurnId: null,
    statusText: null,
    modeByThread: {},
    explicitModeByThread: {},
    stagedModeByThread: {},
    pendingModeBoundaryByThread: {},
    modeTransitioningByThread: {},
    _loaded: true,
  });
}

function sentRequests() {
  return invokeCmdMock.mock.calls
    .filter(([command]) => command === CMD.AGENT_SEND_MESSAGE)
    .map(([, args]) => args.request);
}

describe("模式切换暂存到发送才生效", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeCmdMock.mockReset();
    sidecarFetchMock.mockReset();
    invokeCmdMock.mockResolvedValue(undefined);
    sidecarFetchMock.mockResolvedValue(null);
    listenHostEventMock.mockResolvedValue(vi.fn());
    ensureFreshTokenMock.mockResolvedValue(undefined);
    resetStore();
  });

  it("运行中切换不打断在途流，也不动缓存指纹、用量环与边界", async () => {
    const runtime = { turnId: "turn-a", streamId: "stream-a" };
    useChatStore.setState({
      modeByThread: { "thread-1": "agent" },
      streamingByThread: { "thread-1": runtime },
      contextUsageByThread: { "thread-1": USAGE },
    });

    expect(await useChatStore.getState().setThreadMode("thread-1", "chat")).toBe(true);

    const state = useChatStore.getState();
    expect(state.modeByThread["thread-1"]).toBe("chat");
    expect(state.streamingByThread["thread-1"]).toBe(runtime);
    expect(state.contextUsageByThread["thread-1"]).toBe(USAGE);
    expect(state.threads[0].structureFingerprint).toBe("old");
    expect(state.pendingModeBoundaryByThread["thread-1"]).toBeUndefined();
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("切回原模式撤销暂存，下一次发送不建边界", async () => {
    await useChatStore.getState().setThreadMode("thread-1", "chat");
    await useChatStore.getState().setThreadMode("thread-1", "plan");
    expect(useChatStore.getState().stagedModeByThread["thread-1"]?.fromMode).toBe("agent");
    await useChatStore.getState().setThreadMode("thread-1", "agent");
    expect(useChatStore.getState().stagedModeByThread["thread-1"]).toBeUndefined();

    useChatStore.getState().sendMessage({ content: "same", chatMode: "agent" });
    await vi.waitFor(() => expect(sentRequests()).toHaveLength(1));
    expect(sentRequests()[0]).toMatchObject({ mode_boundary: undefined, cache_epoch: 2 });
  });

  it.each(["agent", "chat", "plan"] as const)(
    "离开 active Complex 到 %s 取消确认时保持 Complex",
    async (targetMode) => {
      useChatStore.setState({
        modeByThread: { "thread-1": "complex" },
        segmentsByThread: { "thread-1": [activePlanSegment()] },
      });
      const confirm = vi.fn().mockResolvedValue(false);

      expect(
        await useChatStore
          .getState()
          .setThreadMode("thread-1", targetMode, { confirmAbandonActiveHarness: confirm }),
      ).toBe(false);
      expect(confirm).toHaveBeenCalledOnce();
      expect(useChatStore.getState().modeByThread["thread-1"]).toBe("complex");
      expect(useChatStore.getState().stagedModeByThread["thread-1"]).toBeUndefined();
      expect(sidecarFetchMock).not.toHaveBeenCalled();
    },
  );

  it("确认离开 Complex 只记下确认，任务照常运行到发送时才放弃", async () => {
    useChatStore.setState({
      modeByThread: { "thread-1": "complex" },
      segmentsByThread: { "thread-1": [activePlanSegment()] },
    });

    expect(
      await useChatStore.getState().setThreadMode("thread-1", "agent", {
        confirmAbandonActiveHarness: async () => true,
      }),
    ).toBe(true);
    expect(useChatStore.getState().stagedModeByThread["thread-1"]).toEqual({
      fromMode: "complex",
      abandonConfirmed: true,
    });
    expect(sidecarFetchMock).not.toHaveBeenCalled();

    sidecarFetchMock.mockResolvedValueOnce({
      plan_id: "plan-1",
      revision: 4,
      lifecycle: "abandoned",
      resumable: false,
      current_todo_index: 0,
    });
    useChatStore.getState().sendMessage({ content: "lite now", chatMode: "agent" });
    await vi.waitFor(() => expect(sentRequests()).toHaveLength(1));

    expect(sidecarFetchMock).toHaveBeenCalledOnce();
    expect(sentRequests()[0]).toMatchObject({
      mode_signature: "agent:lite",
      mode_boundary: true,
      cache_epoch: 2,
    });
    const storedPlan = useChatStore.getState().segmentsByThread["thread-1"][0].metadata?.plan as {
      harnessResume?: { lifecycle: string };
    };
    expect(storedPlan.harnessResume?.lifecycle).toBe("abandoned");
    expect(useChatStore.getState().stagedModeByThread["thread-1"]).toBeUndefined();
  });

  it("切回 Complex 后再切走沿用已确认，不重复弹窗", async () => {
    useChatStore.setState({
      modeByThread: { "thread-1": "complex" },
      segmentsByThread: { "thread-1": [activePlanSegment()] },
    });
    const confirm = vi.fn().mockResolvedValue(true);
    await useChatStore
      .getState()
      .setThreadMode("thread-1", "agent", { confirmAbandonActiveHarness: confirm });
    await useChatStore
      .getState()
      .setThreadMode("thread-1", "chat", { confirmAbandonActiveHarness: confirm });
    expect(confirm).toHaveBeenCalledOnce();
    expect(useChatStore.getState().stagedModeByThread["thread-1"]).toEqual({
      fromMode: "complex",
      abandonConfirmed: true,
    });
  });

  it("发送时放弃失败：中止本次发送、提示错误并保留暂存", async () => {
    useChatStore.setState({
      modeByThread: { "thread-1": "complex" },
      segmentsByThread: { "thread-1": [activePlanSegment("plan-old")] },
    });
    await useChatStore.getState().setThreadMode("thread-1", "plan", {
      confirmAbandonActiveHarness: async () => true,
    });
    sidecarFetchMock
      .mockRejectedValueOnce(
        new SidecarHttpError(409, "stale", "stale_revision", {
          category: "harness_stale_revision",
        }),
      )
      .mockResolvedValueOnce({
        plan_id: "plan-new",
        revision: 8,
        lifecycle: "active",
        resumable: true,
        current_todo_index: 0,
      });

    useChatStore.getState().sendMessage({ content: "plan it", chatMode: "plan" });
    await vi.waitFor(() =>
      expect(useChatStore.getState().errorNoticeByThread["thread-1"]?.detail.code).toBe(
        MODE_SWITCH_ERROR_CODE,
      ),
    );
    expect(sentRequests()).toHaveLength(0);
    expect(useChatStore.getState().stagedModeByThread["thread-1"]?.fromMode).toBe("complex");
    expect(useChatStore.getState().pendingModeBoundaryByThread["thread-1"]).toBeUndefined();
    expect(useChatStore.getState().modeTransitioningByThread["thread-1"]).toBe(false);
  });

  it("边界落盘失败不阻断发送，请求自身携带边界", async () => {
    await useChatStore.getState().setThreadMode("thread-1", "chat");
    invokeCmdMock.mockImplementation(async (command: string) => {
      if (command === CMD.THREAD_UPDATE) throw new Error("disk full");
      return undefined;
    });

    useChatStore.getState().sendMessage({ content: "chat", chatMode: "chat" });
    await vi.waitFor(() => expect(sentRequests()).toHaveLength(1));
    expect(sentRequests()[0]).toMatchObject({ mode_signature: "chat", mode_boundary: true });
  });

  it("loadMessages 不用迟到 active 投影覆盖显式 Lite 意图", async () => {
    const loadedPlanSegment = {
      id: "plan-segment",
      threadId: "thread-1",
      turnId: "turn-1",
      seqNo: 1,
      createdAt: 1,
      role: "assistant" as const,
      segType: "plan" as const,
      content: "",
      metadata: {
        plan: {
          plan_id: "plan-1",
          title: "Old complex",
          summary: "",
          todos: [],
        },
      },
    };
    useChatStore.setState({
      modeByThread: { "thread-1": "agent" },
      explicitModeByThread: { "thread-1": true },
    });
    invokeCmdMock.mockImplementation((command: string) => {
      if (command === CMD.THREAD_MESSAGES_LOAD_PAGE)
        return Promise.resolve({
          segmentsJson: JSON.stringify([loadedPlanSegment]),
          hasMore: false,
          minSeqNo: 1,
          maxSeqNo: 1,
          totalCount: 1,
          revision: 1,
        });
      if (command === CMD.AGENT_OUTPUT_LIST) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
    sidecarFetchMock.mockResolvedValue({
      plan_id: "plan-1",
      revision: 7,
      lifecycle: "active",
      resumable: true,
      current_todo_index: 0,
    });

    await useChatStore.getState().loadMessages("thread-1");

    expect(useChatStore.getState().modeByThread["thread-1"]).toBe("agent");
    const loadedPlan = useChatStore.getState().renderPagesByThread["thread-1"].segments[0].metadata
      ?.plan as { harnessResume?: unknown };
    expect(loadedPlan.harnessResume).toBeUndefined();
  });
});
