import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { singleChunk } from "../threadChunkFixture";
import { installAccountScopeToken } from "../../platform/accountScope";
import { useChatStore } from "../chatStore";
import { createSegment } from "../renderTurns";
import {
  isThreadHydrated,
  markThreadHydrated,
  resetThreadHydration,
  revokeThreadHydration,
  takeThreadReleased,
} from "../chatHydrationGate";
import { resetChatPersistenceForTest, scheduleSave } from "../chatPersistence";

const TEST_SCOPE = {
  authTenantId: "tenant-a",
  principalKey: "p_test",
  storageTenantKey: "tenant-a",
  storageUserKey: "p_test",
  generation: 1,
};
const TID = "long-thread";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn(() => Promise.resolve()) },
}));
vi.mock("../../platform/sidecar", () => ({
  sidecarFetch: vi.fn(() => Promise.resolve(null)),
  SidecarNotReadyError: class extends Error {},
}));

const history = Array.from({ length: 6 }, (_, index) =>
  createSegment(
    TID,
    `turn-${index}`,
    index + 1,
    index % 2 ? "assistant" : "user",
    index % 2 ? "assistant_final" : "user",
    `m${index}`,
  ),
);
const tail = history.slice(-2);
let dbRevision = 7;

function mockHost() {
  invokeCmdMock.mockImplementation((command: string) => {
    if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) {
      return Promise.resolve({
        segmentsJson: JSON.stringify(tail),
        hasMore: true,
        minSeqNo: tail[0].seqNo,
        maxSeqNo: tail[1].seqNo,
        totalCount: history.length,
        revision: dbRevision,
      });
    }
    if (command === CMD.THREAD_MESSAGES_LOAD_CHUNK) {
      return Promise.resolve(singleChunk(history, dbRevision));
    }
    return Promise.resolve(undefined);
  });
}

async function hydrate() {
  await useChatStore.getState().ensureThreadHydrated(TID);
  expect(useChatStore.getState().segmentsByThread[TID]).toHaveLength(history.length);
  expect(isThreadHydrated(TID)).toBe(true);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetThreadHydration();
  resetChatPersistenceForTest();
  installAccountScopeToken(TEST_SCOPE);
  dbRevision = 7;
  mockHost();
  useChatStore.setState({
    threads: [{ id: TID, title: "Long", createdAt: 1, updatedAt: 1, msgCount: history.length }],
    segmentsByThread: {},
    renderPagesByThread: {},
    hydratedRevisionByThread: {},
    messageLoadStatusByThread: {},
    streamingByThread: {},
    subagentTabs: {},
    stagedModeByThread: {},
    pendingModeBoundaryByThread: {},
    modeTransitioningByThread: {},
    _loaded: true,
  });
});

describe("releaseThreadHistory", () => {
  it("内存与库一致时释放全量段，只留最新尾页", async () => {
    await hydrate();

    await expect(useChatStore.getState().releaseThreadHistory(TID)).resolves.toBe("released");

    const state = useChatStore.getState();
    expect(state.segmentsByThread[TID]).toBeUndefined();
    expect(state.hydratedRevisionByThread[TID]).toBeUndefined();
    expect(isThreadHydrated(TID)).toBe(false);
    expect(state.renderPagesByThread[TID]).toMatchObject({
      segments: tail,
      hasMoreBefore: true,
      revision: 7,
    });
    expect(state.messageLoadStatusByThread[TID]).toBe("loaded");
  });

  it("尾页读取期间重新占用、借用水合历史或发生替换，不能清空现有数据", async () => {
    await hydrate();
    const chat = useChatStore.getState();
    let idle = true;
    const first = chat.releaseThreadHistory(TID, () => idle);
    idle = false;
    await expect(first).resolves.toBe("skipped");
    const second = chat.releaseThreadHistory(TID);
    await chat.ensureThreadHydrated(TID);
    await expect(second).resolves.toBe("busy");
    const third = chat.releaseThreadHistory(TID);
    const local = [...chat.segmentsByThread[TID]];
    local[0] = { ...local[0], content: "local change" };
    useChatStore.setState({ segmentsByThread: { [TID]: local } });
    await expect(third).resolves.toBe("busy");
    await expect(chat.releaseThreadHistory(TID)).resolves.toBe("busy");
    expect(useChatStore.getState().segmentsByThread[TID]).toBe(local);
  });

  it("释放后再次水合拿回全量历史", async () => {
    await hydrate();
    await useChatStore.getState().releaseThreadHistory(TID);

    await hydrate();
  });

  it("回收后立即审批：先重新读取全部历史，不能把显示尾页作为写入依据", async () => {
    await hydrate();
    await expect(useChatStore.getState().releaseThreadHistory(TID)).resolves.toBe("released");
    invokeCmdMock.mockClear();
    const approval = useChatStore
      .getState()
      .submitToolApproval("approval", false, "read", "once", TID);
    expect(isThreadHydrated(TID)).toBe(false);
    expect(useChatStore.getState().segmentsByThread[TID]).toBeUndefined();
    await approval;
    const commands = invokeCmdMock.mock.calls.map(([cmd]) => cmd);
    const read = commands.indexOf(CMD.THREAD_MESSAGES_LOAD_CHUNK);
    const submit = commands.indexOf(CMD.AGENT_SUBMIT_TOOL_APPROVAL);
    expect(read).toBeGreaterThanOrEqual(0);
    expect(submit).toBeGreaterThan(read);
    expect(commands.slice(0, submit)).not.toContain(CMD.THREAD_MESSAGES_SAVE);
    expect(commands.slice(0, submit)).not.toContain(CMD.THREAD_MESSAGES_PATCH);
    expect(isThreadHydrated(TID)).toBe(true);
    expect(useChatStore.getState().segmentsByThread[TID].map((s) => s.id)).toEqual(
      history.map((s) => s.id),
    );
  });

  it("流式中不释放", async () => {
    await hydrate();
    useChatStore.setState({
      streamingByThread: { [TID]: { turnId: "t", streamId: "s" } } as never,
    });

    await expect(useChatStore.getState().releaseThreadHistory(TID)).resolves.toBe("busy");
    expect(useChatStore.getState().segmentsByThread[TID]).toHaveLength(history.length);
  });

  it("还有未完成的落盘时不释放", async () => {
    await hydrate();
    scheduleSave(TID, useChatStore.getState().segmentsByThread[TID]);

    await expect(useChatStore.getState().releaseThreadHistory(TID)).resolves.toBe("busy");
    expect(isThreadHydrated(TID)).toBe(true);
  });

  it("库里的修订号与最后一次落盘不一致时不释放", async () => {
    await hydrate();
    dbRevision = 8;

    await expect(useChatStore.getState().releaseThreadHistory(TID)).resolves.toBe("busy");
    expect(useChatStore.getState().segmentsByThread[TID]).toHaveLength(history.length);
    expect(isThreadHydrated(TID)).toBe(true);
  });

  it("有运行中的后台子代理时不释放", async () => {
    await hydrate();
    const group = createSegment(TID, "turn-5", 7, "assistant", "worker_group", "", {
      metadata: { workerGroup: { workers: [{ id: "w1", status: "running" }] } },
    });
    useChatStore.setState((state) => ({
      segmentsByThread: { [TID]: [...state.segmentsByThread[TID], group] },
    }));

    await expect(useChatStore.getState().releaseThreadHistory(TID)).resolves.toBe("busy");
  });

  it("落盘失败撤销放行后内存是唯一副本，不释放", async () => {
    await hydrate();
    revokeThreadHydration(TID);
    invokeCmdMock.mockClear();

    await expect(useChatStore.getState().releaseThreadHistory(TID)).resolves.toBe("skipped");
    expect(useChatStore.getState().segmentsByThread[TID]).toHaveLength(history.length);
    expect(invokeCmdMock).not.toHaveBeenCalledWith(
      CMD.THREAD_MESSAGES_LOAD_PAGE,
      expect.objectContaining({ request: expect.objectContaining({ threadId: TID }) }),
    );
  });
});

describe("releaseThreadHistory · 子代理实况线程", () => {
  const SUB = "subagent-w1";

  function seedSubagent(phase: string | undefined, revision: number | null = 7) {
    markThreadHydrated(SUB, revision);
    useChatStore.setState({
      segmentsByThread: { [SUB]: history.map((segment) => ({ ...segment, threadId: SUB })) },
      subagentTabs: {
        [SUB]: {
          threadId: SUB,
          parentThreadId: TID,
          workspaceUuid: null,
          title: "sub",
          workerId: "w1",
          phase,
        },
      } as never,
    });
  }

  it.each(["ended", "idle"])("这一轮已结束（%s）且已落盘时释放，标签状态保留", async (phase) => {
    seedSubagent(phase);

    await expect(useChatStore.getState().releaseThreadHistory(SUB)).resolves.toBe("released");

    const state = useChatStore.getState();
    expect(state.segmentsByThread[SUB]).toBeUndefined();
    expect(state.subagentTabs[SUB]).toMatchObject({ phase, workerId: "w1" });
    expect(state.renderPagesByThread[SUB]?.segments).toHaveLength(tail.length);
    expect(isThreadHydrated(SUB)).toBe(false);
    expect(takeThreadReleased(SUB)).toBe(true);
  });

  it.each(["running", "waiting", undefined])("还在写实况（%s）时不释放", async (phase) => {
    seedSubagent(phase);

    await expect(useChatStore.getState().releaseThreadHistory(SUB)).resolves.toBe("busy");
    expect(useChatStore.getState().segmentsByThread[SUB]).toHaveLength(history.length);
    expect(isThreadHydrated(SUB)).toBe(true);
  });

  it("从未确认落盘过时不释放，也不读库", async () => {
    seedSubagent("ended", null);

    await expect(useChatStore.getState().releaseThreadHistory(SUB)).resolves.toBe("busy");
    expect(useChatStore.getState().segmentsByThread[SUB]).toHaveLength(history.length);
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("保存放行已撤销（内存是唯一副本）时不释放", async () => {
    seedSubagent("ended");
    revokeThreadHydration(SUB);

    await expect(useChatStore.getState().releaseThreadHistory(SUB)).resolves.toBe("skipped");
    expect(useChatStore.getState().segmentsByThread[SUB]).toHaveLength(history.length);
  });
});
