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
type IdleHandler = (event: { payload: { thread_id: string; released_at_ms: number } }) => void;
const handlers = new Map<string, IdleHandler>();
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: (name: string, handler: IdleHandler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => undefined);
  },
}));

const { useChatStore } = await import("../../stores/chatStore");
const { CMD } = await import("../../platform/commands");
const { EVENT } = await import("../../platform/events");
const { SEND_REJECT_REASON } = await import("../../entities/chat/segmentTypes");
const { ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS, ISSUE_STREAM_ACTIVE_RETRY_MS } =
  await import("./constants");
const { resetThreadIdleSignalForTests } = await import("../../stores/chatActions/threadIdleSignal");
const { ensureIssueDelivery, resetIssueDeliverer } = await import("./issueDeliverer");

const THREAD = "thread-exec";
/** 远小于兜底间隔：只用来把认领、判忙这些异步步骤跑完。 */
const TICK_MS = 20;
const CLAIM = {
  claimId: "ic1",
  seq: 1,
  issueId: "iss-1",
  kind: "initial",
  content: "[StablEdge 任务派发 来源=本人派发的任务]\n修一下登录",
  retryAt: null,
};
const EMPTY = { claimId: null, seq: 0, issueId: "", kind: null, content: "", retryAt: null };

type SendOptions = {
  content: string;
  onRejected?: (reason?: string) => void;
  onUserSegmentSaved?: () => void;
};

let hostBusy = false;
let releasedAt = 0;

function emitIdle(threadId: string) {
  releasedAt += 1;
  handlers.get(EVENT.HOST.AGENT_THREAD_IDLE)?.({
    payload: { thread_id: threadId, released_at_ms: releasedAt },
  });
}

const calls = (name: string) => invokeCmd.mock.calls.filter(([cmd]) => cmd === name);
const settleArgs = () => calls(CMD.ISSUE_DELIVERY_SETTLE).map(([, args]) => args);
const claimCount = () => calls(CMD.ISSUE_DELIVERY_CLAIM).length;
const rejectActive = (options: SendOptions) =>
  options.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE);
const save = (options: SendOptions) => options.onUserSegmentSaved?.();

describe("issue delivery holds the claim across active-stream rejections", () => {
  const sendMessage = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    hostBusy = false;
    releasedAt = 0;
    handlers.clear();
    invokeCmd.mockReset();
    sendMessage.mockReset();
    resetIssueDeliverer();
    resetThreadIdleSignalForTests();
    let claimed = false;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        return hostBusy ? [{ thread_id: THREAD, stream_id: "old" }] : [];
      }
      if (cmd === CMD.ISSUE_DELIVERY_CLAIM) {
        if (claimed) return EMPTY;
        claimed = true;
        return CLAIM;
      }
      if (cmd === CMD.ISSUE_DELIVERY_PENDING) return [];
      return null;
    });
    useChatStore.setState({
      threads: [{ id: THREAD, title: THREAD, createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
      refreshThreadList: vi.fn(async () => undefined),
    });
  });

  afterEach(() => {
    resetIssueDeliverer();
    vi.useRealTimers();
  });

  it("does not settle on STREAM_ACTIVE and resends the same claim right after idle", async () => {
    sendMessage.mockImplementationOnce(rejectActive).mockImplementation(save);
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(settleArgs()).toEqual([]);

    emitIdle(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(TICK_MS * 2).toBeLessThan(ISSUE_STREAM_ACTIVE_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1][0].content).toBe(CLAIM.content);
    // 同一认领重发：只认领过一次，结算的也是这一个 claimId。
    expect(settleArgs()[0]).toEqual({ claimId: "ic1", delivered: true });
    expect(calls(CMD.ISSUE_DELIVERY_CLAIM)[0][1]).toEqual({ threadId: THREAD });
    expect(settleArgs()).toHaveLength(1);
  });

  it("resends on the fallback interval when no idle event arrives", async () => {
    sendMessage.mockImplementationOnce(rejectActive).mockImplementation(save);
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_STREAM_ACTIVE_RETRY_MS - TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(TICK_MS * 2);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(settleArgs()).toEqual([{ claimId: "ic1", delivered: true }]);
  });

  it("settles as failed only after the resend budget is spent, without parking", async () => {
    sendMessage.mockImplementation(rejectActive);
    ensureIssueDelivery(THREAD);
    const budget = ISSUE_STREAM_ACTIVE_RETRY_MS * ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS;
    await vi.advanceTimersByTimeAsync(budget - ISSUE_STREAM_ACTIVE_RETRY_MS / 2);
    expect(settleArgs()).toEqual([]);
    expect(claimCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(ISSUE_STREAM_ACTIVE_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS + 1);
    expect(settleArgs()).toEqual([{ claimId: "ic1", delivered: false }]);
    // 一次预算用尽只算一次失败，没有因连续拒绝停下：循环还会再认领。
    await vi.advanceTimersByTimeAsync(budget);
    expect(claimCount()).toBeGreaterThan(1);
  });

  it("exits without settling when the deliverer is stopped while holding the claim", async () => {
    sendMessage.mockImplementation(rejectActive);
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);

    resetIssueDeliverer();
    await vi.advanceTimersByTimeAsync(
      ISSUE_STREAM_ACTIVE_RETRY_MS * (ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS + 2),
    );
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(settleArgs()).toEqual([]);
    expect(claimCount()).toBe(1);
  });

  it("treats other rejections as failures right away", async () => {
    sendMessage.mockImplementation((options: SendOptions) => options.onRejected?.());
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(settleArgs()).toEqual([{ claimId: "ic1", delivered: false }]);
  });

  it("does not claim while the Host still has an active stream, then claims on idle", async () => {
    hostBusy = true;
    sendMessage.mockImplementation(save);
    ensureIssueDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(ISSUE_STREAM_ACTIVE_RETRY_MS - TICK_MS);
    expect(claimCount()).toBe(0);

    hostBusy = false;
    emitIdle(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(claimCount()).toBeGreaterThan(0);
    expect(settleArgs()).toEqual([{ claimId: "ic1", delivered: true }]);
  });
});
