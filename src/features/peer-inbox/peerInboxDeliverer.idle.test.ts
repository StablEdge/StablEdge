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
const { PEER_STREAM_ACTIVE_RETRY_MS } = await import("./constants");
const { resetThreadIdleSignalForTests } = await import("../../stores/chatActions/threadIdleSignal");
const { ensurePeerDelivery, resetPeerInboxForTests } = await import("./peerInboxDeliverer");

const THREAD = "thread-b";
const OTHER = "thread-other";
/** 远小于兜底间隔：只用来把认领、判忙这些异步步骤跑完。 */
const TICK_MS = 20;
/** 改间隔前的兜底（1s）；空闲事件触发的重投应比它还快。 */
const LEGACY_RETRY_MS = 1_000;

const CLAIM = {
  claim_id: "pc1",
  thread_id: THREAD,
  content: "<peer-message>…</peer-message>",
  messages: [
    {
      id: "pm_1",
      chain_id: "chain-1",
      from_thread_id: "thread-a",
      from_title: "A",
      from_workspace_uuid: null,
      to_thread_id: THREAD,
      in_reply_to: null,
      hop: 1,
      body: "你好",
      created_at_ms: 1,
    },
  ],
};

let hostBusy = false;
let releasedAt = 0;

function emitIdle(threadId: string) {
  releasedAt += 1;
  handlers.get(EVENT.HOST.AGENT_THREAD_IDLE)?.({
    payload: { thread_id: threadId, released_at_ms: releasedAt },
  });
}

const settleCalls = () =>
  invokeCmd.mock.calls.filter(([name]) => name === CMD.PEER_INBOX_SETTLE).map(([, a]) => a);
const claimCalls = () => invokeCmd.mock.calls.filter(([name]) => name === CMD.PEER_INBOX_CLAIM);

describe("peer delivery waits for agent_thread_idle", () => {
  const sendMessage = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    hostBusy = false;
    handlers.clear();
    invokeCmd.mockReset();
    sendMessage.mockReset();
    resetPeerInboxForTests();
    resetThreadIdleSignalForTests();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        return hostBusy ? [{ thread_id: THREAD, stream_id: "old" }] : [];
      }
      if (cmd === CMD.PEER_INBOX_CLAIM) {
        const delivered = settleCalls().some((a) => (a as { delivered: boolean }).delivered);
        return delivered ? null : CLAIM;
      }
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

  afterEach(() => vi.useRealTimers());

  it("claims right after the Host announces idle instead of waiting for the fallback", async () => {
    hostBusy = true;
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(claimCalls()).toHaveLength(0);

    hostBusy = false;
    emitIdle(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("falls back to the interval when no idle event arrives", async () => {
    hostBusy = true;
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    hostBusy = false;
    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS - TICK_MS * 2);
    expect(sendMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TICK_MS * 2);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("is not woken by another thread's idle event", async () => {
    hostBusy = true;
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    hostBusy = false;
    emitIdle(OTHER);
    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS - TICK_MS * 2);
    expect(claimCalls()).toHaveLength(0);
  });

  it("redelivers right after idle following an active-stream rejection", async () => {
    sendMessage
      .mockImplementationOnce((options: { onRejected?: (reason?: string) => void }) =>
        options.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE),
      )
      .mockImplementation((options: { onUserSegmentSaved?: () => void }) =>
        options.onUserSegmentSaved?.(),
      );
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: false }]);

    emitIdle(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(TICK_MS * 2).toBeLessThan(LEGACY_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(settleCalls()).toEqual([
      { threadId: THREAD, claimId: "pc1", delivered: false },
      { threadId: THREAD, claimId: "pc1", delivered: true },
    ]);
  });
});
