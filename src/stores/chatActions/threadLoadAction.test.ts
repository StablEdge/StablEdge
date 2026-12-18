import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { CMD } from "../../platform/commands";
import { useChatStore } from "../chatStore";
import { singleChunk } from "../threadChunkFixture";
import { createSegment } from "../renderTurns";
import { isThreadHydrated, resetThreadHydration } from "../chatHydrationGate";
import { resetChatPersistenceForTest, saveThreadNow } from "../chatPersistence";
import { installAccountScopeToken } from "../../platform/accountScope";
import { THREAD_SAVE_ERROR_CODE } from "../../features/chat/render-window/pageContract";

const TEST_SCOPE = {
  authTenantId: "tenant-a",
  principalKey: "p_test",
  storageTenantKey: "tenant-a",
  storageUserKey: "p_test",
  generation: 1,
};

const invokeCmdMock = vi.hoisted(() => vi.fn());
const sidecarFetchMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));

vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock("../../api/client", () => ({
  apiClient: {
    ensureFreshToken: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock("../../platform/sidecar", () => ({
  sidecarFetch: sidecarFetchMock,
  SidecarNotReadyError: class extends Error {},
}));

const persistedSegment = createSegment(
  "history-thread",
  "turn-1",
  1,
  "user",
  "user",
  "persisted message",
);
const latestSegment = createSegment(
  "history-thread",
  "turn-20",
  20,
  "user",
  "user",
  "latest message",
);

describe("thread message loading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetThreadHydration();
    resetChatPersistenceForTest();
    installAccountScopeToken(TEST_SCOPE);
    sidecarFetchMock.mockResolvedValue(null);
    invokeCmdMock.mockImplementation((command: string) => {
      if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) {
        return Promise.resolve({
          segmentsJson: JSON.stringify([persistedSegment]),
          hasMore: false,
          minSeqNo: 1,
          maxSeqNo: 1,
          totalCount: 1,
          revision: 7,
        });
      }
      if (command === CMD.THREAD_MESSAGES_LOAD_CHUNK) {
        return Promise.resolve(singleChunk([persistedSegment], 7));
      }
      if (command === CMD.AGENT_OUTPUT_LIST) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
    useChatStore.setState({
      threads: [
        {
          id: "history-thread",
          title: "History",
          createdAt: 1,
          updatedAt: 1,
          msgCount: 1,
        },
      ],
      activeThreadId: null,
      openTabIds: [],
      segmentsByThread: { "history-thread": [] },
      renderPagesByThread: {},
      hydratedRevisionByThread: {},
      messageLoadStatusByThread: {},
      fileOutputsByThread: {},
      contextUsageByThread: {},
      streamingByThread: {},
      _loaded: true,
    });
  });

  it("opens persisted history through the render page without full hydration", async () => {
    useChatStore.getState().switchThread("history-thread");

    await vi.waitFor(() => {
      expect(useChatStore.getState().renderPagesByThread["history-thread"]?.segments).toEqual([
        persistedSegment,
      ]);
    });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.THREAD_MESSAGES_LOAD, expect.anything());
    expect(invokeCmdMock.mock.calls.flat()).not.toContain(CMD.THREAD_MESSAGES_LOAD_CHUNK);
  });

  it("retries a failed history load on the next switch", async () => {
    let attempts = 0;
    invokeCmdMock.mockImplementation((command: string) => {
      if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error("temporary read failure"))
          : Promise.resolve({
              segmentsJson: JSON.stringify([persistedSegment]),
              hasMore: false,
              minSeqNo: 1,
              maxSeqNo: 1,
              totalCount: 1,
              revision: 7,
            });
      }
      if (command === CMD.AGENT_OUTPUT_LIST) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });

    useChatStore.getState().switchThread("history-thread");
    await vi.waitFor(() => {
      expect(useChatStore.getState().messageLoadStatusByThread["history-thread"]).toBe("failed");
    });

    useChatStore.getState().switchThread("history-thread");
    await vi.waitFor(() => {
      expect(useChatStore.getState().renderPagesByThread["history-thread"]?.segments).toEqual([
        persistedSegment,
      ]);
    });
    expect(attempts).toBe(2);
  });

  it("deduplicates complete hydration and authorizes canonical state", async () => {
    const first = useChatStore.getState().ensureThreadHydrated("history-thread");
    const second = useChatStore.getState().ensureThreadHydrated("history-thread");
    await Promise.all([first, second]);

    expect(useChatStore.getState().segmentsByThread["history-thread"]).toEqual([persistedSegment]);
    expect(useChatStore.getState().hydratedRevisionByThread["history-thread"]).toBe(7);
    expect(
      invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_LOAD_CHUNK),
    ).toHaveLength(1);
  });

  it("does not treat stream-only segments as complete persisted history", async () => {
    useChatStore.setState({
      segmentsByThread: { "history-thread": [latestSegment] },
      renderPagesByThread: {},
      messageLoadStatusByThread: { "history-thread": "failed" },
      streamingByThread: {
        "history-thread": { turnId: latestSegment.turnId, streamId: "stream-recovery" },
      },
    });

    await useChatStore.getState().ensureThreadHydrated("history-thread");

    expect(
      invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_LOAD_CHUNK),
    ).toHaveLength(1);
    expect(useChatStore.getState().segmentsByThread["history-thread"]).toEqual([
      persistedSegment,
      latestSegment,
    ]);
    expect(isThreadHydrated("history-thread")).toBe(true);
  });

  it("keeps the save gate closed when complete hydration fails", async () => {
    useChatStore.setState({
      segmentsByThread: { "history-thread": [latestSegment] },
      renderPagesByThread: {},
      messageLoadStatusByThread: { "history-thread": "failed" },
      streamingByThread: {
        "history-thread": { turnId: latestSegment.turnId, streamId: "stream-recovery" },
      },
    });
    invokeCmdMock.mockImplementation((command: string) => {
      if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) {
        return Promise.resolve({
          segmentsJson: JSON.stringify([persistedSegment]),
          hasMore: false,
          minSeqNo: 1,
          maxSeqNo: 1,
          totalCount: 1,
          revision: 7,
        });
      }
      if (command === CMD.THREAD_MESSAGES_LOAD_CHUNK) {
        return Promise.reject(new Error("full history unavailable"));
      }
      return Promise.resolve(undefined);
    });

    await expect(useChatStore.getState().ensureThreadHydrated("history-thread")).rejects.toThrow(
      "full history unavailable",
    );
    expect(isThreadHydrated("history-thread")).toBe(false);
  });

  it("msg_count 为 0 时仍向宿主核实完整历史，不把本地空状态当权威", async () => {
    useChatStore.setState({
      threads: [
        { id: "history-thread", title: "History", createdAt: 1, updatedAt: 1, msgCount: 0 },
      ],
      segmentsByThread: {},
    });

    await useChatStore.getState().ensureThreadHydrated("history-thread");

    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.THREAD_MESSAGES_LOAD_CHUNK, {
      afterOrd: null,
      threadId: "history-thread",
    });
    expect(useChatStore.getState().segmentsByThread["history-thread"]).toEqual([persistedSegment]);
    expect(useChatStore.getState().hydratedRevisionByThread["history-thread"]).toBe(7);
  });

  it("把内存中未落盘的片段并回完整历史，并按库内 revision 补存", async () => {
    useChatStore.setState({ segmentsByThread: { "history-thread": [latestSegment] } });

    await useChatStore.getState().ensureThreadHydrated("history-thread");

    expect(useChatStore.getState().segmentsByThread["history-thread"]).toEqual([
      persistedSegment,
      latestSegment,
    ]);
    // 水合时预置了增量基线（只含库里读出的段）：补存只发未落盘的那一段，不再完整保存。
    await vi.waitFor(() => {
      const patch = invokeCmdMock.mock.calls.find(
        ([command]) => command === CMD.THREAD_MESSAGES_PATCH,
      );
      expect(patch?.[1]).toMatchObject({
        threadId: "history-thread",
        expectedRevision: 7,
        removedIds: [],
      });
    });
    const patch = invokeCmdMock.mock.calls.find(
      ([command]) => command === CMD.THREAD_MESSAGES_PATCH,
    )?.[1] as { upsertsJson: string; removedIds: string[] };
    const upserts = JSON.parse(patch.upsertsJson) as ChatSegment[];
    expect(upserts).toEqual([latestSegment]);
    expect(upserts[0].content).toBe("latest message");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.THREAD_MESSAGES_SAVE, expect.anything());
    // 把这次 patch 套到库内容上读回，与内存段逐段一致。
    const stored = new Map([[persistedSegment.id, persistedSegment]]);
    for (const segment of upserts) stored.set(segment.id, segment);
    for (const id of patch.removedIds) stored.delete(id);
    const readBack = [...stored.values()].sort((left, right) => left.seqNo - right.seqNo);
    expect(readBack).toEqual(useChatStore.getState().segmentsByThread["history-thread"]);
  });

  it("旧格式拆分出的片段多于宿主条目数时照常完成水合", async () => {
    const legacy = [
      { id: "u1", role: "user", content: "hi", timestamp: 1 },
      { id: "a1", role: "assistant", content: "done", thinkingContent: "think", timestamp: 2 },
    ];
    invokeCmdMock.mockImplementation(async (command: string) => {
      if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) {
        return {
          segmentsJson: JSON.stringify(legacy),
          hasMore: false,
          minSeqNo: 0,
          maxSeqNo: 0,
          totalCount: 2,
          revision: 9,
        };
      }
      return command === CMD.THREAD_MESSAGES_LOAD_CHUNK ? singleChunk(legacy, 9) : undefined;
    });

    await useChatStore.getState().ensureThreadHydrated("history-thread");

    expect(
      useChatStore.getState().segmentsByThread["history-thread"].map((segment) => segment.segType),
    ).toEqual(["user", "thinking", "assistant_final"]);
    expect(isThreadHydrated("history-thread")).toBe(true);
  });

  it("保存重试仍失败时撤销水合记录并提示，下次发送重新水合", async () => {
    await useChatStore.getState().ensureThreadHydrated("history-thread");
    invokeCmdMock.mockImplementation((command: string) =>
      command === CMD.THREAD_MESSAGES_SAVE || command === CMD.THREAD_MESSAGES_PATCH
        ? Promise.reject(new Error("database is locked"))
        : Promise.resolve(undefined),
    );

    saveThreadNow("history-thread", [persistedSegment, latestSegment]);

    await vi.waitFor(
      () => {
        const state = useChatStore.getState();
        expect(state.errorNoticeByThread["history-thread"]?.detail.code).toBe(
          THREAD_SAVE_ERROR_CODE,
        );
        expect(state.hydratedRevisionByThread).not.toHaveProperty("history-thread");
      },
      { timeout: 5000 },
    );
    expect(isThreadHydrated("history-thread")).toBe(false);
    // 水合后先走增量；patch 被拒后退回完整保存。
    const writeCommands = new Set<string>([CMD.THREAD_MESSAGES_PATCH, CMD.THREAD_MESSAGES_SAVE]);
    const writes = invokeCmdMock.mock.calls
      .map(([command]) => command as string)
      .filter((command) => writeCommands.has(command));
    expect(writes.slice(0, 2)).toEqual([CMD.THREAD_MESSAGES_PATCH, CMD.THREAD_MESSAGES_SAVE]);
    expect(writes.filter((command) => command === CMD.THREAD_MESSAGES_PATCH)).toHaveLength(1);
  });

  it("导航跨页跳转时从当前页最早位置连续补页直到覆盖目标，不留缺口", async () => {
    const middleSegment = createSegment("history-thread", "turn-10", 10, "user", "user", "middle");
    invokeCmdMock.mockImplementation(
      (command: string, args?: { request?: { beforeSeqNo?: number } }) => {
        if (command !== CMD.THREAD_MESSAGES_LOAD_PAGE) return Promise.resolve(undefined);
        const before = args?.request?.beforeSeqNo ?? null;
        if (before === 20) {
          return Promise.resolve({
            segmentsJson: JSON.stringify([middleSegment]),
            hasMore: true,
            minSeqNo: 10,
            maxSeqNo: 10,
            totalCount: 3,
            revision: 7,
          });
        }
        if (before === 10) {
          return Promise.resolve({
            segmentsJson: JSON.stringify([persistedSegment]),
            hasMore: false,
            minSeqNo: 1,
            maxSeqNo: 1,
            totalCount: 3,
            revision: 7,
          });
        }
        throw new Error(`unexpected cursor ${before}`);
      },
    );
    useChatStore.setState({
      renderPagesByThread: {
        "history-thread": {
          segments: [latestSegment],
          hasMoreBefore: true,
          minSeqNo: 20,
          maxSeqNo: 20,
          totalCount: 3,
          revision: 7,
          loadingEarlier: false,
        },
      },
    });

    await useChatStore.getState().loadMessagesAround("history-thread", 1);

    const page = useChatStore.getState().renderPagesByThread["history-thread"];
    expect(page?.segments.map((segment) => segment.seqNo)).toEqual([1, 10, 20]);
    expect(page?.minSeqNo).toBe(1);
    expect(page?.hasMoreBefore).toBe(false);
    expect(
      invokeCmdMock.mock.calls.filter(([command]) => command === CMD.THREAD_MESSAGES_LOAD_PAGE),
    ).toHaveLength(2);
  });

  it("目标已在渲染页内时不发起任何补页请求", async () => {
    useChatStore.setState({
      renderPagesByThread: {
        "history-thread": {
          segments: [persistedSegment, latestSegment],
          hasMoreBefore: true,
          minSeqNo: 1,
          maxSeqNo: 20,
          totalCount: 2,
          revision: 7,
          loadingEarlier: false,
        },
      },
    });

    await useChatStore.getState().loadMessagesAround("history-thread", 5);

    expect(invokeCmdMock).not.toHaveBeenCalledWith(
      CMD.THREAD_MESSAGES_LOAD_PAGE,
      expect.anything(),
    );
  });
});
