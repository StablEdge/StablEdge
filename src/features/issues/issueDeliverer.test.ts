import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));
type HostHandler = (event: { payload: { thread_id: string } }) => void;
const hostHandlers: HostHandler[] = [];
const unlisten = vi.fn();
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: (_name: string, handler: HostHandler) => {
    hostHandlers.push(handler);
    return Promise.resolve(unlisten);
  },
}));

const { useChatStore } = await import("../../stores/chatStore");
const { CMD } = await import("../../platform/commands");
const { CommandError } = await import("../../platform/invoke");
const {
  ISSUE_BUSY_RETRY_MS,
  ISSUE_ERROR_RETRY_MS,
  ISSUE_MAX_CONSECUTIVE_ERRORS,
  ISSUE_MIN_RETRY_DELAY_MS,
  ISSUE_SAVE_TIMEOUT_MS,
  ISSUE_SETTLE_RETRIES,
  ISSUE_SETTLE_RETRY_MS,
} = await import("./constants");
const { ensureIssueDelivery, installIssueDeliverer, resetIssueDeliverer } =
  await import("./issueDeliverer");

const THREAD = "thread-exec";
const CLAIM = {
  claimId: "ic1",
  seq: 1,
  issueId: "iss-1",
  kind: "initial",
  content: "[StablEdge 任务派发 来源=本人派发的任务]\n修一下登录",
  retryAt: null,
};
const EMPTY = { claimId: null, seq: 0, issueId: "", kind: null, content: "", retryAt: null };

const calls = (name: string) => invokeCmd.mock.calls.filter(([cmd]) => cmd === name);
const settleArgs = () => calls(CMD.ISSUE_DELIVERY_SETTLE).map(([, args]) => args);
const claimCount = () => calls(CMD.ISSUE_DELIVERY_CLAIM).length;

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5));
}

const thread = (id: string) => ({ id, title: id, createdAt: 1, updatedAt: 1, cacheEpoch: 1 });

describe("issue deliverer", () => {
  const sendMessage = vi.fn();
  const refreshThreadList = vi.fn(async () => undefined);

  beforeEach(() => {
    invokeCmd.mockReset();
    sendMessage.mockReset();
    refreshThreadList.mockReset();
    refreshThreadList.mockResolvedValue(undefined);
    unlisten.mockReset();
    hostHandlers.length = 0;
    resetIssueDeliverer();
    useChatStore.setState({
      threads: [thread(THREAD)],
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
      refreshThreadList,
    });
  });

  afterEach(() => vi.useRealTimers());

  /** 第一次认领给出一条投递，之后都是空。 */
  function claimOnce(onClaim?: () => void) {
    let claimed = false;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_DELIVERY_CLAIM) {
        if (claimed) return EMPTY;
        claimed = true;
        onClaim?.();
        return CLAIM;
      }
      if (cmd === CMD.ISSUE_DELIVERY_PENDING) return [];
      return null;
    });
  }

  it("sends a plain user turn with the host prefix and settles delivered once saved", async () => {
    claimOnce();
    ensureIssueDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);
    const options = sendMessage.mock.calls[0][0];
    expect(options).toMatchObject({ threadId: THREAD, content: CLAIM.content, chatMode: "agent" });
    // 本人派发走普通用户消息：不带 systemOrigin，也不带 peerMessages。
    expect(options.systemOrigin).toBeUndefined();
    expect(options.peerMessages).toBeUndefined();
    expect(settleArgs()).toEqual([]);
    options.onUserSegmentSaved();
    await waitFor(() => claimCount() >= 2);
    expect(settleArgs()).toEqual([{ claimId: "ic1", delivered: true }]);
    expect(claimCount()).toBe(2);
  });

  it("does not claim while the thread is answering and resumes once idle", async () => {
    vi.useFakeTimers();
    useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "t", streamId: "s" } } });
    claimOnce();
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_BUSY_RETRY_MS * 3);
    expect(claimCount()).toBe(0);
    useChatStore.setState({ streamingByThread: {} });
    await vi.advanceTimersByTimeAsync(ISSUE_BUSY_RETRY_MS);
    expect(claimCount()).toBeGreaterThan(0);
  });

  it("releases the claim as failed when the thread got busy after claiming", async () => {
    vi.useFakeTimers();
    claimOnce(() =>
      useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "q", streamId: "q" } } }),
    );
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_BUSY_RETRY_MS);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(settleArgs()).toEqual([{ claimId: "ic1", delivered: false }]);
  });

  it("settles as failed when the send is rejected", async () => {
    vi.useFakeTimers();
    claimOnce();
    sendMessage.mockImplementation((options: { onRejected?: () => void }) =>
      options.onRejected?.(),
    );
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(100);
    expect(settleArgs()).toEqual([{ claimId: "ic1", delivered: false }]);
  });

  it("abandons a send that never saves before the timeout", async () => {
    vi.useFakeTimers();
    claimOnce();
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_SAVE_TIMEOUT_MS + 100);
    const options = sendMessage.mock.calls[0][0];
    expect(options.isAbandoned()).toBe(true);
    options.onUserSegmentSaved();
    await vi.advanceTimersByTimeAsync(100);
    expect(settleArgs()).toEqual([{ claimId: "ic1", delivered: false }]);
  });

  it("parks after consecutive failures until forced again", async () => {
    vi.useFakeTimers();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_DELIVERY_CLAIM) return CLAIM;
      return null;
    });
    sendMessage.mockImplementation((options: { onRejected?: () => void }) =>
      options.onRejected?.(),
    );
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_ERROR_RETRY_MS * (ISSUE_MAX_CONSECUTIVE_ERRORS + 2));
    expect(claimCount()).toBe(ISSUE_MAX_CONSECUTIVE_ERRORS);
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_ERROR_RETRY_MS);
    expect(claimCount()).toBe(ISSUE_MAX_CONSECUTIVE_ERRORS);
    ensureIssueDelivery(THREAD, true);
    await vi.advanceTimersByTimeAsync(10);
    expect(claimCount()).toBe(ISSUE_MAX_CONSECUTIVE_ERRORS + 1);
  });

  it("schedules a retry at the host-provided retryAt when nothing is claimable yet", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    let first = true;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd !== CMD.ISSUE_DELIVERY_CLAIM) return null;
      if (first) {
        first = false;
        return { ...EMPTY, retryAt: now + 10_000 };
      }
      return EMPTY;
    });
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(claimCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(claimCount()).toBe(2);
  });

  it("waits at least the minimum delay for a retryAt in the past", async () => {
    vi.useFakeTimers();
    let first = true;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd !== CMD.ISSUE_DELIVERY_CLAIM) return null;
      if (first) {
        first = false;
        return { ...EMPTY, retryAt: Date.now() - 1_000 };
      }
      return EMPTY;
    });
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_MIN_RETRY_DELAY_MS / 2);
    expect(claimCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(ISSUE_MIN_RETRY_DELAY_MS);
    expect(claimCount()).toBe(2);
  });

  function settleFailing(retryable: boolean) {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_DELIVERY_CLAIM) return settleArgs().length === 0 ? CLAIM : EMPTY;
      if (cmd === CMD.ISSUE_DELIVERY_SETTLE) {
        throw new CommandError({ code: "ISSUE_STORE_FAILED", message: "down", retryable });
      }
      return [];
    });
    sendMessage.mockImplementation((options: { onUserSegmentSaved?: () => void }) =>
      options.onUserSegmentSaved?.(),
    );
  }

  it("retries a transient settle failure within its budget", async () => {
    vi.useFakeTimers();
    settleFailing(true);
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_SETTLE_RETRY_MS * 5);
    expect(settleArgs()).toHaveLength(1 + ISSUE_SETTLE_RETRIES);
  });

  it("does not retry a stale claim settle", async () => {
    vi.useFakeTimers();
    settleFailing(false);
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_SETTLE_RETRY_MS * 5);
    expect(settleArgs()).toHaveLength(1);
  });

  it("skips claiming when the thread stays unknown after refresh", async () => {
    useChatStore.setState({ threads: [] });
    claimOnce();
    ensureIssueDelivery(THREAD);
    await waitFor(() => refreshThreadList.mock.calls.length > 0);
    await new Promise((r) => setTimeout(r, 20));
    expect(claimCount()).toBe(0);
  });

  it("delivers on ISSUE_DELIVERY_CHANGED and on startup pending, then cleans up", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_DELIVERY_PENDING) return ["thread-p"];
      if (cmd === CMD.ISSUE_DELIVERY_CLAIM) return EMPTY;
      return null;
    });
    useChatStore.setState({ threads: [thread(THREAD), thread("thread-p")] });
    const dispose = installIssueDeliverer();
    await waitFor(() => claimCount() > 0);
    expect(calls(CMD.ISSUE_DELIVERY_CLAIM)[0][1]).toEqual({ threadId: "thread-p" });
    hostHandlers[0]({ payload: { thread_id: THREAD } });
    await waitFor(() => claimCount() > 1);
    expect(calls(CMD.ISSUE_DELIVERY_CLAIM)[1][1]).toEqual({ threadId: THREAD });
    dispose();
    await waitFor(() => unlisten.mock.calls.length > 0);
    expect(unlisten).toHaveBeenCalled();
  });
});
