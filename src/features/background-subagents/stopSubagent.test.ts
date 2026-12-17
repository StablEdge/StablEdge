import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { useBackgroundSubagentStore } from "./backgroundSubagentStore";
import {
  reconcileStoppingWorker,
  settleOrphanedWorker,
  stopSubagent,
  SUBAGENT_CANCEL_NOT_RUNNING,
  SUBAGENT_STOP_TIMEOUT_MS,
  SubagentStopTimeout,
} from "./stopSubagent";
import { POLL_LIVE_KEY, POLL_LIVE_STREAM_KEY, POLL_LIVE_WORKERS_KEY } from "./workerLiveness";

const THREAD = "thread-1";
const TURN = "turn-1";

function card(status: WorkerInfo["status"]): ChatSegment {
  return {
    id: "seg-wg",
    threadId: THREAD,
    turnId: TURN,
    role: "assistant",
    segType: "worker_group",
    content: "",
    seqNo: 1,
    createdAt: 0,
    metadata: {
      workerGroup: {
        workers: [{ id: "w1", title: "调研", status, parentThreadId: THREAD }],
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

function seedCanonical(status: WorkerInfo["status"]) {
  useChatStore.setState({
    segmentsByThread: { [THREAD]: [card(status)] },
    renderPagesByThread: {},
  });
}

/** 重启后分页载入：完整历史被清掉，卡片只在尾页里。 */
function seedPagedOnly(status: WorkerInfo["status"]) {
  useChatStore.setState({
    segmentsByThread: {},
    renderPagesByThread: {
      [THREAD]: {
        segments: [card(status)],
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

function sidecar(cancel: string, poll: unknown) {
  invokeCmd.mockImplementation((cmd: unknown) =>
    Promise.resolve(cmd === CMD.AGENT_CANCEL_SUBAGENT ? cancel : poll),
  );
}

function live(streamActive: boolean, workers: string[] = [], running: string[] = []) {
  return {
    running: running.map((worker_id) => ({ worker_id })),
    [POLL_LIVE_KEY]: { [POLL_LIVE_STREAM_KEY]: streamActive, [POLL_LIVE_WORKERS_KEY]: workers },
  };
}

function cardStatus(): string | undefined {
  const group = useChatStore.getState().segmentsByThread[THREAD]?.[0]?.metadata?.workerGroup as
    | WorkerGroupData
    | undefined;
  return group?.workers[0]?.status;
}

describe("stopSubagent", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    scheduleSave.mockClear();
    hydrate.mockClear();
    useChatStore.setState({ ensureThreadHydrated: hydrate, streamingByThread: {} });
    useBackgroundSubagentStore.setState({ byThread: {} });
  });

  it("分页载入后（segmentsByThread 为空）先水合，再把残留卡片收尾为已中止并落库", async () => {
    seedPagedOnly("running");
    sidecar(SUBAGENT_CANCEL_NOT_RUNNING, live(false));
    expect(await stopSubagent(THREAD, "w1")).toBe("settled");
    expect(hydrate).toHaveBeenCalledWith(THREAD);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_CANCEL_SUBAGENT, {
      threadId: THREAD,
      workerId: "w1",
    });
    expect(cardStatus()).toBe("cancelled");
    expect(scheduleSave).toHaveBeenCalled();
  });

  it("正常中止时等 worker_done 收尾，不抢先改卡片", async () => {
    seedCanonical("running");
    sidecar("cancelled", live(false));
    expect(await stopSubagent(THREAD, "w1")).toBe("cancelling");
    expect(cardStatus()).toBe("running");
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it("主流还登记着时不收尾（子代理可能还在沙箱队列里），返回 unconfirmed", async () => {
    seedCanonical("running");
    sidecar(SUBAGENT_CANCEL_NOT_RUNNING, live(true));
    expect(await stopSubagent(THREAD, "w1")).toBe("unconfirmed");
    expect(cardStatus()).toBe("running");
  });

  it("sidecar 报告子图或后台任务还在跑时不收尾", async () => {
    seedCanonical("running");
    sidecar(SUBAGENT_CANCEL_NOT_RUNNING, live(false, ["w1"]));
    expect(await stopSubagent(THREAD, "w1")).toBe("unconfirmed");
    sidecar(SUBAGENT_CANCEL_NOT_RUNNING, live(false, [], ["w1"]));
    expect(await stopSubagent(THREAD, "w1")).toBe("unconfirmed");
    expect(cardStatus()).toBe("running");
  });

  it("旧版 sidecar（快照里没有 live）退回后台轮询结果", async () => {
    seedCanonical("running");
    sidecar(SUBAGENT_CANCEL_NOT_RUNNING, { running: [] });
    useBackgroundSubagentStore.getState().setThread(THREAD, {
      undelivered: 0,
      running: [
        { worker_id: "w1", name: "researcher", title: "调研", status: "running", started_at_ms: 0 },
      ],
    });
    expect(await stopSubagent(THREAD, "w1")).toBe("unconfirmed");
    useBackgroundSubagentStore.setState({ byThread: {} });
    expect(await stopSubagent(THREAD, "w1")).toBe("settled");
    expect(cardStatus()).toBe("cancelled");
  });

  describe("超时分支", () => {
    const never = () => new Promise<never>(() => undefined);

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("取消请求挂住时超时抛出 SubagentStopTimeout", async () => {
      seedCanonical("running");
      invokeCmd.mockImplementation(never);
      const result = stopSubagent(THREAD, "w1");
      const assertion = expect(result).rejects.toBeInstanceOf(SubagentStopTimeout);
      await vi.advanceTimersByTimeAsync(SUBAGENT_STOP_TIMEOUT_MS);
      await assertion;
      expect(cardStatus()).toBe("running");
    });

    it("水合挂住时超时返回 unconfirmed，不收尾", async () => {
      seedPagedOnly("running");
      useChatStore.setState({ ensureThreadHydrated: vi.fn(never) });
      sidecar(SUBAGENT_CANCEL_NOT_RUNNING, live(false));
      const result = stopSubagent(THREAD, "w1");
      await vi.advanceTimersByTimeAsync(SUBAGENT_STOP_TIMEOUT_MS);
      expect(await result).toBe("unconfirmed");
      expect(scheduleSave).not.toHaveBeenCalled();
    });

    it("存活探测挂住时超时退回后台轮询结果", async () => {
      seedCanonical("running");
      invokeCmd.mockImplementation((cmd: unknown) =>
        cmd === CMD.AGENT_CANCEL_SUBAGENT ? Promise.resolve(SUBAGENT_CANCEL_NOT_RUNNING) : never(),
      );
      const result = stopSubagent(THREAD, "w1");
      await vi.advanceTimersByTimeAsync(SUBAGENT_STOP_TIMEOUT_MS);
      expect(await result).toBe("settled");
      expect(cardStatus()).toBe("cancelled");
    });
  });

  it("已请求中止后对账：sidecar 确认不在跑就收尾，否则 unconfirmed", async () => {
    seedCanonical("running");
    sidecar("cancelled", live(false, ["w1"]));
    expect(await reconcileStoppingWorker(THREAD, "w1")).toBe("unconfirmed");
    expect(cardStatus()).toBe("running");
    sidecar("cancelled", live(false));
    expect(await reconcileStoppingWorker(THREAD, "w1")).toBe("settled");
    expect(cardStatus()).toBe("cancelled");
  });

  it("已结束的卡片不被改写", async () => {
    seedCanonical("done");
    sidecar(SUBAGENT_CANCEL_NOT_RUNNING, live(false));
    expect(await settleOrphanedWorker(THREAD, "w1")).toBe(false);
    expect(cardStatus()).toBe("done");
  });
});
