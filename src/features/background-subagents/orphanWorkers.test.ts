import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn((..._args: unknown[]) => Promise.resolve<unknown>(undefined));
const scheduleSave = vi.fn((..._args: unknown[]) => undefined);

vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: (...args: unknown[]) => scheduleSave(...args),
}));

import type { ChatSegment, WorkerGroupData, WorkerInfo } from "../../entities/chat/types";
import { CMD } from "../../platform/commands";
import { useChatStore } from "../../stores/chatStore";
import { installOrphanWorkerReconcile, reconcileOrphanedWorkers } from "./orphanWorkers";
import { POLL_LIVE_KEY, POLL_LIVE_STREAM_KEY, POLL_LIVE_WORKERS_KEY } from "./workerLiveness";

const THREAD = "thread-orphan";

function card(workers: Array<[string, WorkerInfo["status"]]>): ChatSegment {
  return {
    id: "seg-wg",
    threadId: THREAD,
    turnId: "turn-1",
    role: "assistant",
    segType: "worker_group",
    content: "",
    seqNo: 1,
    createdAt: 0,
    metadata: {
      workerGroup: {
        workers: workers.map(([id, status]) => ({ id, title: id, status, parentThreadId: THREAD })),
        allDone: false,
      } satisfies WorkerGroupData,
    },
  };
}

const hydrate = vi.fn((threadId: string) => {
  const page = useChatStore.getState().renderPagesByThread[threadId];
  useChatStore.setState((state) => ({
    segmentsByThread: { ...state.segmentsByThread, [threadId]: page?.segments ?? [] },
  }));
  return Promise.resolve();
});

/** 重启后分页载入的样子：segmentsByThread 为空，卡片只在尾页里。 */
function seedPagedOnly(workers: Array<[string, WorkerInfo["status"]]>) {
  useChatStore.setState({
    segmentsByThread: {},
    renderPagesByThread: {
      [THREAD]: {
        segments: [card(workers)],
        hasMoreBefore: false,
        minSeqNo: 1,
        maxSeqNo: 1,
        totalCount: 1,
        revision: 1,
        loadingEarlier: false,
      },
    },
  });
}

function pollReturns(poll: unknown) {
  invokeCmd.mockImplementation((cmd: unknown) =>
    Promise.resolve(cmd === CMD.AGENT_WORKERS_POLL ? poll : undefined),
  );
}

function live(streamActive: boolean, workers: string[] = [], running: string[] = []) {
  return {
    running: running.map((worker_id) => ({ worker_id })),
    [POLL_LIVE_KEY]: { [POLL_LIVE_STREAM_KEY]: streamActive, [POLL_LIVE_WORKERS_KEY]: workers },
  };
}

function statuses(): Record<string, string> {
  const group = useChatStore.getState().segmentsByThread[THREAD]?.[0]?.metadata?.workerGroup as
    | WorkerGroupData
    | undefined;
  return Object.fromEntries((group?.workers ?? []).map((w) => [w.id, w.status]));
}

describe("reconcileOrphanedWorkers", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    scheduleSave.mockClear();
    hydrate.mockClear();
    useChatStore.setState({
      ensureThreadHydrated: hydrate,
      streamingByThread: {},
      messageLoadStatusByThread: {},
    });
  });

  it("重启后：尾页里的 running 卡片在 sidecar 已无登记时水合并收尾，活着的不动", async () => {
    seedPagedOnly([
      ["dead", "running"],
      ["bg-alive", "running"],
      ["sub-alive", "pending"],
      ["finished", "done"],
    ]);
    pollReturns(live(false, ["sub-alive"], ["bg-alive"]));
    expect(await reconcileOrphanedWorkers(THREAD)).toEqual(["dead"]);
    expect(hydrate).toHaveBeenCalledWith(THREAD);
    expect(statuses()).toEqual({
      dead: "cancelled",
      "bg-alive": "running",
      "sub-alive": "pending",
      finished: "done",
    });
    expect(scheduleSave).toHaveBeenCalledWith(THREAD, expect.any(Array));
  });

  it("旧版 sidecar 的快照里没有 live 时不收尾、也不水合", async () => {
    seedPagedOnly([["w1", "running"]]);
    pollReturns({ running: [] });
    expect(await reconcileOrphanedWorkers(THREAD)).toEqual([]);
    expect(hydrate).not.toHaveBeenCalled();
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it("主流还登记着时不收尾", async () => {
    seedPagedOnly([["w1", "running"]]);
    pollReturns(live(true));
    expect(await reconcileOrphanedWorkers(THREAD)).toEqual([]);
    expect(hydrate).not.toHaveBeenCalled();
  });

  it("没有未结束的卡片或这条对话正在流式时不打扰 sidecar", async () => {
    seedPagedOnly([["w1", "done"]]);
    expect(await reconcileOrphanedWorkers(THREAD)).toEqual([]);
    seedPagedOnly([["w1", "running"]]);
    useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "t2", streamId: "s2" } } });
    expect(await reconcileOrphanedWorkers(THREAD)).toEqual([]);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("历史载入完成时自动对账", async () => {
    seedPagedOnly([["w1", "running"]]);
    pollReturns(live(false));
    const uninstall = installOrphanWorkerReconcile();
    try {
      useChatStore.setState({ messageLoadStatusByThread: { [THREAD]: "loaded" } });
      await vi.waitFor(() => expect(statuses()).toEqual({ w1: "cancelled" }));
    } finally {
      uninstall();
    }
  });
});
