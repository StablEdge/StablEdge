import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));

const { useChatStore } = await import("../../stores/chatStore");
const { CMD } = await import("../../platform/commands");
const { CommandError } = await import("../../platform/invoke");
const { findWorkerTurnId, applyBackgroundEvent } = await import("./backgroundSubagentEvents");
const {
  BACKGROUND_BUSY_RETRY_MS,
  BACKGROUND_FIRST_POLL_WAIT_MS,
  BACKGROUND_POLL_WAIT_MS,
  BACKGROUND_SETTLE_RETRIES,
  BACKGROUND_SETTLE_RETRY_MS,
  BACKGROUND_WAKE_SAVE_TIMEOUT_MS,
  ensureBackgroundPolling,
  resetBackgroundPollingForTests,
} = await import("./backgroundSubagentPoller");
const { SYSTEM_ORIGIN_SUBAGENT_RESULTS } = await import("./subagentWakeText");
const { useBackgroundSubagentStore } = await import("./backgroundSubagentStore");
const { deferTurnCompletion, resetTurnCompletionForTests, setTurnCompletionIdleWatcher } =
  await import("./turnCompletionNotice");

const THREAD = "thread-1";

function workerGroup(turnId: string, workerId: string): ChatSegment {
  return {
    id: `wg-${turnId}`,
    threadId: THREAD,
    turnId,
    role: "assistant",
    segType: "worker_group",
    content: "",
    seqNo: 2,
    createdAt: 1,
    metadata: {
      workerGroup: {
        workers: [{ id: workerId, title: "调研", status: "running", parentThreadId: THREAD }],
        allDone: false,
      },
    },
  } as ChatSegment;
}

function assistant(turnId: string, seqNo: number): ChatSegment {
  return {
    id: `a-${turnId}`,
    threadId: THREAD,
    turnId,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    seqNo,
    createdAt: 1,
  } as ChatSegment;
}

const snapshot = (over: Record<string, unknown> = {}) => ({
  events: [],
  cursor: 0,
  running: [],
  undelivered: 0,
  ...over,
});

const settleCalls = () =>
  invokeCmd.mock.calls
    .filter(([name]) => name === CMD.AGENT_WORKERS_SETTLE)
    .map(([, args]) => args);

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5));
}

describe("background subagent events", () => {
  beforeEach(() => {
    useChatStore.setState({
      segmentsByThread: {
        [THREAD]: [assistant("t1", 1), workerGroup("t1", "w1"), assistant("t2", 3)],
      },
    });
  });

  it("finds the turn holding the worker card, else the last assistant turn", () => {
    const segments = useChatStore.getState().segmentsByThread[THREAD];
    expect(findWorkerTurnId(segments, "w1")).toBe("t1");
    expect(findWorkerTurnId(segments, "unknown")).toBe("t2");
  });

  it("marks the original card done when worker_done arrives after the turn ended", () => {
    applyBackgroundEvent(THREAD, {
      type: "worker_done",
      worker_id: "w1",
      success: true,
      answer: "好了",
    });
    const group = useChatStore
      .getState()
      .segmentsByThread[THREAD].find((s) => s.segType === "worker_group");
    const worker = (
      group?.metadata?.workerGroup as { workers: { status: string; answer?: string }[] }
    ).workers[0];
    expect(worker.status).toBe("done");
    expect(worker.answer).toBe("好了");
  });

  it("skips a worker_done the stream already delivered", () => {
    const done = { type: "worker_done", worker_id: "w1", success: true, answer: "好了" };
    applyBackgroundEvent(THREAD, done);
    const childId = "subagent-w1";
    const before = useChatStore.getState().segmentsByThread[childId]?.length ?? 0;
    applyBackgroundEvent(THREAD, done);
    expect(useChatStore.getState().segmentsByThread[childId]?.length ?? 0).toBe(before);
  });

  it("does not touch threads that are not loaded", () => {
    applyBackgroundEvent("not-loaded", { type: "worker_done", worker_id: "w1", success: true });
    expect(useChatStore.getState().segmentsByThread["not-loaded"]).toBeUndefined();
  });
});

describe("background subagent poller", () => {
  const sendMessage = vi.fn();

  beforeEach(() => {
    invokeCmd.mockReset();
    sendMessage.mockReset();
    resetBackgroundPollingForTests();
    resetTurnCompletionForTests();
    useBackgroundSubagentStore.setState({ byThread: {} });
    useChatStore.setState({
      segmentsByThread: { [THREAD]: [] },
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
    });
  });

  afterEach(() => vi.useRealTimers());

  function claimOnce(content: string, onClaim?: () => void) {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_WORKERS_CLAIM) {
        onClaim?.();
        return { claim_id: "c1", results: [{}], content };
      }
      if (cmd === CMD.AGENT_WORKERS_SETTLE) return { settled: 1 };
      const claimed = invokeCmd.mock.calls.some(([name]) => name === CMD.AGENT_WORKERS_CLAIM);
      return snapshot({ cursor: 1, undelivered: claimed ? 0 : 1 });
    });
  }

  it("wakes a system turn and settles the claim once the user segment is saved", async () => {
    claimOnce("【后台子代理结论送达】…");
    ensureBackgroundPolling(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const options = sendMessage.mock.calls[0][0];
    expect(options).toMatchObject({
      threadId: THREAD,
      content: "【后台子代理结论送达】…",
      chatMode: "agent",
      systemOrigin: SYSTEM_ORIGIN_SUBAGENT_RESULTS,
    });
    expect(settleCalls()).toEqual([]);
    options.onUserSegmentSaved();
    await waitFor(() => settleCalls().length > 0);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "c1", delivered: true }]);
  });

  it("releases the claim when the wake is never saved", async () => {
    vi.useFakeTimers();
    claimOnce("结论");
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(BACKGROUND_WAKE_SAVE_TIMEOUT_MS + 1_000);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "c1", delivered: false }]);
  });

  it("releases the claim right away when the send is rejected", async () => {
    vi.useFakeTimers();
    claimOnce("结论");
    sendMessage.mockImplementation((options: { onRejected?: () => void }) =>
      options.onRejected?.(),
    );
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(BACKGROUND_BUSY_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "c1", delivered: false }]);
  });

  it("abandons a wake that times out, so a late send is dropped and never settles as delivered", async () => {
    vi.useFakeTimers();
    claimOnce("结论");
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(BACKGROUND_WAKE_SAVE_TIMEOUT_MS + 1_000);
    const options = sendMessage.mock.calls[0][0];
    expect(options.isAbandoned()).toBe(true);
    options.onUserSegmentSaved();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "c1", delivered: false }]);
  });

  function settleFailing(retryable: boolean, failures: number) {
    let failed = 0;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_WORKERS_CLAIM)
        return { claim_id: "c1", results: [{}], content: "结论" };
      if (cmd === CMD.AGENT_WORKERS_SETTLE) {
        if (failed < failures) {
          failed += 1;
          throw new CommandError({ code: "SIDECAR_OP_FAILED", message: "down", retryable });
        }
        return { settled: 1 };
      }
      const claimed = invokeCmd.mock.calls.some(([name]) => name === CMD.AGENT_WORKERS_CLAIM);
      return snapshot({ cursor: 1, undelivered: claimed ? 0 : 1 });
    });
    sendMessage.mockImplementation((options: { onRejected?: () => void }) =>
      options.onRejected?.(),
    );
  }

  it("retries a transient settle failure once", async () => {
    vi.useFakeTimers();
    settleFailing(true, 1);
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(BACKGROUND_BUSY_RETRY_MS + BACKGROUND_SETTLE_RETRY_MS);
    expect(settleCalls()).toHaveLength(2);
  });

  it("gives up after the retry budget and leaves the claim to its lease", async () => {
    vi.useFakeTimers();
    settleFailing(true, 5);
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(BACKGROUND_BUSY_RETRY_MS + 5 * BACKGROUND_SETTLE_RETRY_MS);
    expect(settleCalls()).toHaveLength(1 + BACKGROUND_SETTLE_RETRIES);
  });

  it("does not retry a settle failure that is not transient", async () => {
    vi.useFakeTimers();
    settleFailing(false, 5);
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(BACKGROUND_BUSY_RETRY_MS + 5 * BACKGROUND_SETTLE_RETRY_MS);
    expect(settleCalls()).toHaveLength(1);
  });

  it("does not wake while the thread is still answering", async () => {
    useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "t9", streamId: "s9" } } });
    vi.useFakeTimers();
    invokeCmd.mockResolvedValue(snapshot({ undelivered: 1 }));
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(invokeCmd.mock.calls.some(([name]) => name === CMD.AGENT_WORKERS_CLAIM)).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("releases the claim without sending when the thread got busy meanwhile", async () => {
    vi.useFakeTimers();
    // 认领返回前，排队消息抢先开了一轮。
    claimOnce("结论", () =>
      useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "q", streamId: "q" } } }),
    );
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "c1", delivered: false }]);
  });

  it("publishes running workers and stops once nothing is left", async () => {
    const running = [
      { worker_id: "w1", name: "researcher", title: "调研", status: "running", started_at_ms: 1 },
    ];
    invokeCmd.mockResolvedValueOnce(snapshot({ running })).mockResolvedValue(snapshot());
    ensureBackgroundPolling(THREAD);
    await waitFor(() => invokeCmd.mock.calls.length >= 2);
    await waitFor(() => !(THREAD in useBackgroundSubagentStore.getState().byThread));
    expect(useBackgroundSubagentStore.getState().byThread[THREAD]).toBeUndefined();
  });

  it("publishes the running list right away instead of after a full long poll", async () => {
    const running = [
      { worker_id: "t1", kind: "terminal", name: "terminal", title: "等构建", status: "running" },
    ];
    invokeCmd
      .mockResolvedValueOnce(snapshot({ running }))
      .mockResolvedValueOnce(snapshot({ running }))
      .mockResolvedValue(snapshot());
    ensureBackgroundPolling(THREAD);
    await waitFor(() => invokeCmd.mock.calls.length >= 2);
    const waits = invokeCmd.mock.calls.map(([, args]) => (args as { waitMs: number }).waitMs);
    expect(waits.slice(0, 2)).toEqual([BACKGROUND_FIRST_POLL_WAIT_MS, BACKGROUND_POLL_WAIT_MS]);
  });

  it("polls again after the loop exits when asked to poll while it was running", async () => {
    let release: (value: unknown) => void = () => undefined;
    invokeCmd
      .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
      .mockResolvedValue(snapshot());
    ensureBackgroundPolling(THREAD);
    // 一个后台终端刚登记，可旧轮询手里是登记前「没有在跑」的快照。
    ensureBackgroundPolling(THREAD);
    release(snapshot());
    await waitFor(() => invokeCmd.mock.calls.length >= 2);
    expect(invokeCmd.mock.calls.length).toBe(2);
  });

  describe("完成通知推迟到后台空闲", () => {
    beforeEach(() => setTurnCompletionIdleWatcher(ensureBackgroundPolling));

    it("没有后台任务时首次轮询后就发", async () => {
      invokeCmd.mockResolvedValue(snapshot());
      const notify = vi.fn();
      deferTurnCompletion(THREAD, notify);
      await waitFor(() => notify.mock.calls.length > 0);
      expect(notify).toHaveBeenCalledOnce();
    });

    it("子代理 / 后台终端还在跑时不发，跑完才发", async () => {
      const running = [
        { worker_id: "t1", kind: "terminal", name: "terminal", title: "等构建", status: "running" },
      ];
      let release: (value: unknown) => void = () => undefined;
      invokeCmd
        .mockResolvedValueOnce(snapshot({ running }))
        .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
        .mockResolvedValue(snapshot());
      const notify = vi.fn();
      deferTurnCompletion(THREAD, notify);
      await waitFor(() => invokeCmd.mock.calls.length >= 2);
      expect(notify).not.toHaveBeenCalled();
      release(snapshot());
      await waitFor(() => notify.mock.calls.length > 0);
      expect(notify).toHaveBeenCalledOnce();
    });

    it("唤醒轮还在答时不发，留给它结束时登记的通知", async () => {
      claimOnce("结论");
      sendMessage.mockImplementation((options: { onUserSegmentSaved: () => void }) => {
        useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "w", streamId: "w" } } });
        options.onUserSegmentSaved();
      });
      const notify = vi.fn();
      deferTurnCompletion(THREAD, notify);
      await waitFor(() => settleCalls().length > 0);
      // 结算后还有一次「什么都不剩」的轮询，轮询器随即退出。
      await new Promise((r) => setTimeout(r, 50));
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(notify).not.toHaveBeenCalled();
    });
  });
});
