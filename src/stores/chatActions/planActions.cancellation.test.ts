import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useChatStore } from "../chatStore";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { createSegment } from "../renderTurns";
import { markThreadHydrated } from "../chatHydrationGate";
import { useTurnWithdrawalStore } from "../turnWithdrawalStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

const THREAD_ID = "thread-1";
const USER_TURN_ID = "turn-user-1";
const STREAM_ID = "stream-1";

describe("撤回前确认 Host 流已取消", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTurnWithdrawalStore.setState({ pendingByThread: {} });
    markThreadHydrated(THREAD_ID);
    useChatStore.setState({
      threads: [
        {
          id: THREAD_ID,
          title: "Thread",
          createdAt: 1,
          updatedAt: 1,
          cacheEpoch: 7,
        },
      ],
      activeThreadId: THREAD_ID,
      hydratedRevisionByThread: { [THREAD_ID]: 0 },
      segmentsByThread: {
        [THREAD_ID]: [createSegment(THREAD_ID, USER_TURN_ID, 1, "user", "user", "原消息")],
      },
      streamingByThread: {
        [THREAD_ID]: { streamId: STREAM_ID, turnId: "turn-assistant-1" },
      },
      statusTextByThread: {},
      completedUnreadThreadIds: [],
    });
  });

  it("Host 确认 cancelled 后才撤回本地消息", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        return [
          {
            thread_id: THREAD_ID,
            stream_id: STREAM_ID,
            assistant_turn_id: "turn-assistant-1",
            status: "streaming",
          },
        ];
      }
      if (cmd === CMD.AGENT_ABORT_STREAM) {
        return { found: true, accepted: true, final_state: "cancelled" };
      }
      if (cmd === CMD.THREAD_LIST) {
        return [{ id: THREAD_ID, cache_epoch: 7 }];
      }
      return undefined;
    });

    useQueuedMessageStore.setState({ pausedByThread: {} });
    const text = await useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID);

    expect(useQueuedMessageStore.getState().pausedByThread[THREAD_ID]).toBe(true);
    expect(text).toBe("原消息");
    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toEqual([]);
    // 前端已知 stream_id：直接按它取消，不再先按 thread 查 Host。
    expect(invokeCmdMock.mock.calls[0]).toEqual([
      CMD.AGENT_ABORT_STREAM,
      { streamId: STREAM_ID, reason: undefined },
    ]);
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.AGENT_ACTIVE_STREAMS);
    expect(useChatStore.getState().threads[0].cacheEpoch).toBe(7);
    expect(useChatStore.getState().threads[0].cacheBoundaryPending).toMatchObject({
      reason: "withdraw",
      baseCacheEpoch: 7,
    });
    const updates = invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_UPDATE);
    expect(updates[0][1].request.cacheMetadata.cache_boundary_pending).toContain(
      '"reason":"withdraw"',
    );
    expect(updates).toHaveLength(1);
  });

  it("边界元数据持久化失败时不截断本地历史", async () => {
    useChatStore.setState({ streamingByThread: {} });
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) return [];
      if (cmd === CMD.THREAD_LIST) return [{ id: THREAD_ID, cache_epoch: 7 }];
      if (cmd === CMD.THREAD_UPDATE) throw new Error("disk full");
      return undefined;
    });

    await expect(useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID)).rejects.toThrow(
      "disk full",
    );
    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toHaveLength(1);
    expect(useChatStore.getState().threads[0].cacheEpoch).toBe(7);
  });

  it("创建历史边界前采用 Host 的较新 epoch", async () => {
    useChatStore.setState({ streamingByThread: {} });
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) return [];
      if (cmd === CMD.THREAD_LIST) return [{ id: THREAD_ID, cache_epoch: 8 }];
      return undefined;
    });

    await useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID);

    expect(useChatStore.getState().threads[0].cacheEpoch).toBe(8);
    expect(useChatStore.getState().threads[0].cacheBoundaryPending).toMatchObject({
      reason: "withdraw",
      baseCacheEpoch: 8,
    });
    const update = invokeCmdMock.mock.calls.find(([cmd]) => cmd === CMD.THREAD_UPDATE);
    expect(update?.[1].request.cacheMetadata.cache_boundary_pending).toContain(
      '"baseCacheEpoch":8',
    );
  });

  it("前端没有流时回退按 thread 查 Host，查到的流同样先确认取消", async () => {
    useChatStore.setState({ streamingByThread: {} });
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        return [
          {
            thread_id: THREAD_ID,
            stream_id: STREAM_ID,
            assistant_turn_id: "turn-assistant-1",
            status: "streaming",
          },
        ];
      }
      if (cmd === CMD.AGENT_ABORT_STREAM) {
        return { found: true, accepted: true, final_state: "cancelled" };
      }
      if (cmd === CMD.THREAD_LIST) return [{ id: THREAD_ID, cache_epoch: 7 }];
      return undefined;
    });

    await useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID);

    expect(invokeCmdMock.mock.calls.slice(0, 2).map(([cmd]) => cmd)).toEqual([
      CMD.AGENT_ACTIVE_STREAMS,
      CMD.AGENT_ABORT_STREAM,
    ]);
    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toEqual([]);
  });

  it("Host 只确认 cancellation_requested 时保留本地消息", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        return [
          {
            thread_id: THREAD_ID,
            stream_id: STREAM_ID,
            assistant_turn_id: "turn-assistant-1",
            status: "streaming",
          },
        ];
      }
      return { found: true, accepted: true, final_state: "cancellation_requested" };
    });

    await expect(useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID)).rejects.toThrow(
      "Host 未确认流已停止",
    );
    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toHaveLength(1);
  });

  it("找不到这条用户消息时不判为无人回答，撤回也不改动历史与流", async () => {
    invokeCmdMock.mockResolvedValue([]);
    expect(useChatStore.getState().hasVisibleAiOutput("turn-missing", THREAD_ID)).toBe(true);

    await expect(useChatStore.getState().withdrawTurn("turn-missing", THREAD_ID)).resolves.toBe("");
    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toHaveLength(1);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeDefined();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.AGENT_ABORT_STREAM, expect.anything());
  });
});
