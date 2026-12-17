import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { AccountScopeToken } from "../../platform/accountScope";

const invokeCmd = vi.fn();
const flushThreadSave = vi.fn(async () => undefined);
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  captureAccountScopeToken: () => ({ generation: 1 }) as unknown as AccountScopeToken,
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
  flushThreadSave: (...args: unknown[]) => flushThreadSave(...(args as [])),
}));

const { useChatStore } = await import("../../stores/chatStore");
const { CMD } = await import("../../platform/commands");
const { WORKER_KIND } = await import("../../generated/ipc_constants");
const { useBackgroundCompactStore } = await import("./backgroundCompactStore");
const { coveredPrefixFingerprint } = await import("./compactAnchor");
const { keepPendingCompactionAfterTurn } =
  await import("../../stores/streamHandlers/streamBackgroundCompact");
const { ensureBackgroundPolling, resetBackgroundPollingForTests } =
  await import("../background-subagents/backgroundSubagentPoller");
const { useBackgroundSubagentStore } =
  await import("../background-subagents/backgroundSubagentStore");

const THREAD = "thread-post-turn";
const COMPACTION_ID = "compaction-1";

function seg(seqNo: number, extra: Partial<ChatSegment> = {}): ChatSegment {
  return {
    id: `s${seqNo}`,
    threadId: THREAD,
    turnId: seqNo < 4 ? "turn-a" : "turn-b",
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType: "assistant_final",
    content: `c${seqNo}`,
    ...extra,
  } as ChatSegment;
}

const PAYLOAD = {
  compaction_id: COMPACTION_ID,
  cut_anchor: { seq: 3 },
  summary_text: "轮后摘要",
  tokens_before: 170_000,
  tokens_after: 40_000,
  messages_compacted: 2,
  cache_epoch: 2,
};

const COMPACTION_JOB = {
  worker_id: COMPACTION_ID,
  kind: WORKER_KIND.COMPACTION,
  status: "running",
};

function stash(segments: ChatSegment[]) {
  useBackgroundCompactStore.getState().start(THREAD, {
    compactionId: COMPACTION_ID,
    coversThroughSeqNo: 2,
    prefixFingerprint: coveredPrefixFingerprint(segments, 2),
    tokensBefore: 170_000,
    contextWindow: 200_000,
  });
}

/** sidecar：第一次 poll 报一个做完待认领的压缩，认领后清零。 */
function serveCompaction(payload: Record<string, unknown> = PAYLOAD) {
  let claimed = false;
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.AGENT_WORKERS_CLAIM) {
      claimed = true;
      return { claim_id: "c1", results: [{ worker_id: COMPACTION_ID, payload }], content: "" };
    }
    if (cmd === CMD.AGENT_WORKERS_SETTLE) return { settled: 1 };
    if (cmd === CMD.AGENT_WORKERS_POLL) {
      return { events: [], cursor: 0, running: [], undelivered: 0, compactions: claimed ? 0 : 1 };
    }
    return undefined;
  });
}

const callsOf = (name: string) =>
  invokeCmd.mock.calls.filter(([cmd]) => cmd === name).map(([, args]) => args);
const summaries = () =>
  (useChatStore.getState().segmentsByThread[THREAD] || []).filter((s) => s.segType === "summary");

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5));
}

describe("post-turn compaction delivery", () => {
  const sendMessage = vi.fn();
  const segments = [seg(1), seg(2), seg(3), seg(4), seg(5)];

  beforeEach(() => {
    invokeCmd.mockReset();
    flushThreadSave.mockClear();
    sendMessage.mockReset();
    resetBackgroundPollingForTests();
    useBackgroundSubagentStore.setState({ byThread: {} });
    useBackgroundCompactStore.setState({ byThread: {} });
    useChatStore.setState({
      segmentsByThread: { [THREAD]: segments },
      threads: [{ id: THREAD, title: "t", createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
      streamingByThread: {},
      modeTransitioningByThread: {},
      sendMessage,
    });
  });

  it("claims by kind, writes the summary segment, saves and settles as delivered without waking a turn", async () => {
    stash(segments);
    serveCompaction();
    ensureBackgroundPolling(THREAD);
    await waitFor(() => callsOf(CMD.AGENT_WORKERS_SETTLE).length > 0);

    expect(callsOf(CMD.AGENT_WORKERS_CLAIM)).toEqual([
      { threadId: THREAD, kind: WORKER_KIND.COMPACTION },
    ]);
    const [summary] = summaries();
    expect(summary.content).toBe("轮后摘要");
    expect(summary.turnId).toBe("turn-b");
    expect(summary.metadata).toMatchObject({
      coversThroughSeqNo: 2,
      background: true,
      cacheEpoch: 2,
    });
    expect(flushThreadSave).toHaveBeenCalledTimes(1);
    expect(callsOf(CMD.AGENT_WORKERS_SETTLE)).toEqual([
      { threadId: THREAD, claimId: "c1", delivered: true },
    ]);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(useBackgroundCompactStore.getState().byThread[THREAD]).toBeUndefined();
  });

  it("discards a result whose covered prefix changed after the turn", async () => {
    stash(segments);
    useChatStore.setState({
      segmentsByThread: { [THREAD]: [seg(1), seg(2, { content: "已编辑" }), seg(3), seg(4)] },
    });
    serveCompaction();
    ensureBackgroundPolling(THREAD);
    await waitFor(() => callsOf(CMD.AGENT_WORKERS_SETTLE).length > 0);
    expect(summaries()).toEqual([]);
    expect(flushThreadSave).not.toHaveBeenCalled();
    expect(callsOf(CMD.AGENT_WORKERS_SETTLE)).toEqual([
      { threadId: THREAD, claimId: "c1", delivered: false, discard: true },
    ]);
  });

  it("discards a result without a matching stash (reloaded, or replaced by a newer task)", async () => {
    serveCompaction();
    ensureBackgroundPolling(THREAD);
    await waitFor(() => callsOf(CMD.AGENT_WORKERS_SETTLE).length > 0);
    expect(summaries()).toEqual([]);
    expect(callsOf(CMD.AGENT_WORKERS_SETTLE)[0]).toMatchObject({ discard: true });
  });

  it("discards a result superseded by a later summary", async () => {
    stash(segments);
    useChatStore.setState({
      segmentsByThread: {
        [THREAD]: [...segments, seg(6, { segType: "summary", content: "新摘要" })],
      },
    });
    serveCompaction();
    ensureBackgroundPolling(THREAD);
    await waitFor(() => callsOf(CMD.AGENT_WORKERS_SETTLE).length > 0);
    expect(summaries().map((s) => s.content)).toEqual(["新摘要"]);
    expect(callsOf(CMD.AGENT_WORKERS_SETTLE)[0]).toMatchObject({ discard: true });
  });

  it("does not claim while the thread is busy", async () => {
    stash(segments);
    serveCompaction();
    useChatStore.setState({ streamingByThread: { [THREAD]: true } as never });
    ensureBackgroundPolling(THREAD);
    await waitFor(() => callsOf(CMD.AGENT_WORKERS_POLL).length > 0);
    await new Promise((r) => setTimeout(r, 20));
    expect(callsOf(CMD.AGENT_WORKERS_CLAIM)).toEqual([]);
    expect(useBackgroundCompactStore.getState().byThread[THREAD]).toBeDefined();
    useChatStore.setState({ streamingByThread: {} });
  });

  it("keeps compaction jobs out of the background task bar but keeps polling until they finish", async () => {
    stash(segments);
    let polls = 0;
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd !== CMD.AGENT_WORKERS_POLL) return Promise.resolve(undefined);
      polls += 1;
      // 第二次起长轮询挂住：任务还在跑，轮询没有退出。
      if (polls > 1) return new Promise(() => undefined);
      return Promise.resolve({
        events: [],
        cursor: 0,
        running: [COMPACTION_JOB],
        undelivered: 0,
        compactions: 0,
      });
    });
    ensureBackgroundPolling(THREAD);
    await waitFor(() => polls >= 2);
    expect(polls).toBe(2);
    expect(useBackgroundSubagentStore.getState().byThread[THREAD]?.running ?? []).toEqual([]);
    // 任务还在跑：暂存保留，提示条继续显示。
    expect(useBackgroundCompactStore.getState().byThread[THREAD]).toBeDefined();
  });

  it("clears the stash once the idle thread has no compaction left", async () => {
    stash(segments);
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.AGENT_WORKERS_POLL
        ? { events: [], cursor: 0, running: [], undelivered: 0, compactions: 0 }
        : undefined,
    );
    ensureBackgroundPolling(THREAD);
    await waitFor(() => !useBackgroundCompactStore.getState().byThread[THREAD]);
    expect(useBackgroundCompactStore.getState().byThread[THREAD]).toBeUndefined();
  });

  it("re-takes the prefix fingerprint at turn end, so in-turn rewrites of the covered range are tolerated", () => {
    stash(segments);
    const rewritten = [seg(1), seg(2, { content: "plan 推进" }), ...segments.slice(2)];
    keepPendingCompactionAfterTurn(THREAD, rewritten);
    expect(useBackgroundCompactStore.getState().byThread[THREAD]?.prefixFingerprint).toBe(
      coveredPrefixFingerprint(rewritten, 2),
    );
  });
});
