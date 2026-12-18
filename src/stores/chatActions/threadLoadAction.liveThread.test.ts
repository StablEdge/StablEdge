import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment, StoredPlan } from "../../entities/chat/types";
import { CMD } from "../../platform/commands";
import { singleChunk } from "../threadChunkFixture";
import { installAccountScopeToken } from "../../platform/accountScope";
import { useChatStore } from "../chatStore";
import { createSegment } from "../renderTurns";
import {
  isThreadHydrated,
  resetThreadHydration,
  updateThreadHydratedRevision,
} from "../chatHydrationGate";
import { resetChatPersistenceForTest } from "../chatPersistence";
import { findInterruptedHarnessPlan, getSegmentPlan } from "../planHelpers";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const sidecarFetchMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn(() => Promise.resolve()) },
}));
vi.mock("../../platform/sidecar", () => ({
  sidecarFetch: sidecarFetchMock,
  SidecarNotReadyError: class extends Error {},
}));

const TID = "live-thread";
const plan: StoredPlan = {
  plan_id: "plan-1",
  title: "Demo",
  summary: "summary",
  todos: [{ id: "t1", content: "first", status: "pending" }],
};
const planSegment: ChatSegment = {
  ...createSegment(TID, "turn-plan", 1, "assistant", "plan", ""),
  metadata: { plan },
};
const history: ChatSegment[] = [
  planSegment,
  ...Array.from({ length: 5 }, (_, index) =>
    createSegment(TID, `turn-${index + 2}`, index + 2, "user", "user", `message ${index + 2}`),
  ),
];
const tail = history.slice(-2);

let dbRevision = 7;

function pageOf(segments: ChatSegment[], hasMore: boolean) {
  return {
    segmentsJson: JSON.stringify(segments),
    hasMore,
    minSeqNo: segments[0]?.seqNo ?? null,
    maxSeqNo: segments.at(-1)?.seqNo ?? null,
    totalCount: history.length,
    revision: dbRevision,
  };
}

describe("活跃对话的分页与水合", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetThreadHydration();
    resetChatPersistenceForTest();
    installAccountScopeToken({
      authTenantId: "tenant-a",
      principalKey: "p_test",
      storageTenantKey: "tenant-a",
      storageUserKey: "p_test",
      generation: 1,
    });
    dbRevision = 7;
    sidecarFetchMock.mockResolvedValue(null);
    invokeCmdMock.mockImplementation(
      (command: string, args?: { request?: { beforeSeqNo?: number | null } }) => {
        if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) {
          const before = args?.request?.beforeSeqNo ?? null;
          if (before === null) return Promise.resolve(pageOf(tail, true));
          return Promise.resolve(
            pageOf(
              history.filter((segment) => segment.seqNo < before),
              false,
            ),
          );
        }
        if (command === CMD.THREAD_MESSAGES_LOAD_CHUNK) {
          return Promise.resolve(singleChunk(history, dbRevision));
        }
        if (command === CMD.AGENT_OUTPUT_LIST) return Promise.resolve([]);
        return Promise.resolve(undefined);
      },
    );
    useChatStore.setState({
      threads: [{ id: TID, title: "Live", createdAt: 1, updatedAt: 1, msgCount: history.length }],
      segmentsByThread: {},
      renderPagesByThread: {
        [TID]: {
          segments: tail,
          hasMoreBefore: true,
          minSeqNo: tail[0].seqNo,
          maxSeqNo: tail.at(-1)!.seqNo,
          totalCount: history.length,
          revision: 7,
          loadingEarlier: false,
        },
      },
      hydratedRevisionByThread: {},
      messageLoadStatusByThread: { [TID]: "loaded" },
      streamingByThread: {},
      modeByThread: {},
      explicitModeByThread: {},
      _loaded: true,
    });
  });

  it("自己落盘推进的 revision 不当作外部改动，上滚照常拼接且不撤销水合", async () => {
    await useChatStore.getState().ensureThreadHydrated(TID);
    dbRevision = 8;
    updateThreadHydratedRevision(TID, 8);
    invokeCmdMock.mockClear();

    await useChatStore.getState().loadEarlierMessages(TID);

    const page = useChatStore.getState().renderPagesByThread[TID];
    expect(page?.segments.map((segment) => segment.seqNo)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(page?.revision).toBe(8);
    expect(isThreadHydrated(TID)).toBe(true);
    expect(useChatStore.getState().segmentsByThread[TID]).toHaveLength(history.length);
  });

  it("流式进行中遇到外部 revision 变化时重载尾页，但不撤销水合、不丢内存段", async () => {
    await useChatStore.getState().ensureThreadHydrated(TID);
    useChatStore.setState({
      streamingByThread: { [TID]: { turnId: "turn-6", streamId: "stream-1" } },
    });
    dbRevision = 9;

    await useChatStore.getState().loadEarlierMessages(TID);

    const state = useChatStore.getState();
    expect(isThreadHydrated(TID)).toBe(true);
    expect(state.hydratedRevisionByThread[TID]).toBe(7);
    expect(state.segmentsByThread[TID]).toHaveLength(history.length);
    expect(state.messageLoadStatusByThread[TID]).toBe("loaded");
    expect(state.renderPagesByThread[TID]?.revision).toBe(9);
  });

  it("方案卡不在尾页时也能识别中断的 Harness：切到复杂模式并给出续跑卡", async () => {
    sidecarFetchMock.mockResolvedValue({
      plan_id: "plan-1",
      revision: 3,
      lifecycle: "active",
      resumable: true,
      current_todo_index: 0,
    });
    useChatStore.setState({ renderPagesByThread: {}, messageLoadStatusByThread: {} });

    await useChatStore.getState().loadMessages(TID);

    const state = useChatStore.getState();
    expect(sidecarFetchMock).toHaveBeenCalledWith(
      `/api/v1/agent/harness/active/${encodeURIComponent(TID)}`,
    );
    expect(state.modeByThread[TID]).toBe("complex");
    expect(isThreadHydrated(TID)).toBe(true);
    const interrupted = findInterruptedHarnessPlan(state.segmentsByThread[TID] ?? []);
    expect(interrupted?.plan_id).toBe("plan-1");
    expect(getSegmentPlan(state.segmentsByThread[TID][0])?.harnessResume?.revision).toBe(3);
  });
});
