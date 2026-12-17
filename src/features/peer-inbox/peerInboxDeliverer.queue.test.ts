/**
 * 对话忙时连续来信：按顺序、合并成一轮、只送一次；撞流软拒绝后重投；保存超时按 Host 活动流兜底。
 * mock 写法沿用 `peerInboxDeliverer.test.ts`（该文件已到行数基线，新用例放这里）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeerMessageView } from "../../generated/commands";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  saveThreadNow: vi.fn(),
  scheduleSave: vi.fn(),
}));
type HostHandler = (event: { payload: { thread_id: string } }) => void;
const hostHandlers: HostHandler[] = [];
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: (_name: string, handler: HostHandler) => {
    hostHandlers.push(handler);
    return Promise.resolve(vi.fn());
  },
}));

const { useChatStore } = await import("../../stores/chatStore");
const { CMD } = await import("../../platform/commands");
const {
  PEER_BODY_SEPARATOR,
  PEER_BUSY_RETRY_MS,
  PEER_SAVE_TIMEOUT_MS,
  PEER_STREAM_ACTIVE_RETRY_MS,
} = await import("./constants");
const { SEND_REJECT_REASON } = await import("../../entities/chat/segmentTypes");
const { ensurePeerDelivery, installPeerInboxDeliverer, resetPeerInboxForTests } =
  await import("./peerInboxDeliverer");

const THREAD = "thread-b";
const OWN_STREAM = "stream-peer";
const BODIES = ["1", "2", "3"];
/** 让事件、微任务与短轮询都跑完、又远短于任何退避的推进量。 */
const SETTLE_TICK_MS = 100;

const message = (index: number): PeerMessageView => ({
  id: `pm_${index + 1}`,
  chain_id: "chain-1",
  from_thread_id: "thread-a",
  from_title: "A",
  from_workspace_uuid: null,
  to_thread_id: THREAD,
  in_reply_to: null,
  hop: 0,
  body: BODIES[index],
  created_at_ms: index + 1,
});

const CLAIM = {
  claim_id: "pc1",
  thread_id: THREAD,
  content: "<peer-message>…</peer-message>",
  messages: BODIES.map((_, index) => message(index)),
};

type Settle = { threadId: string; claimId: string; delivered: boolean };
const settleCalls = () =>
  invokeCmd.mock.calls
    .filter(([name]) => name === CMD.PEER_INBOX_SETTLE)
    .map(([, args]) => args as Settle);
const deliveredSettles = () => settleCalls().filter((args) => args.delivered);
const claimCalls = () => invokeCmd.mock.calls.filter(([name]) => name === CMD.PEER_INBOX_CLAIM);
const thread = (id: string) => ({ id, title: id, createdAt: 1, updatedAt: 1, cacheEpoch: 1 });

describe("peer inbox delivery queue", () => {
  const sendMessage = vi.fn();
  let hostStreams: Array<{ thread_id: string; stream_id: string }> = [];

  /** 三封信一直在信箱里，直到结算为已送达；Host 活动流表取 `hostStreams`。 */
  function inboxUntilDelivered() {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) return hostStreams;
      if (cmd === CMD.PEER_INBOX_CLAIM) return deliveredSettles().length ? null : CLAIM;
      if (cmd === CMD.PEER_INBOX_SETTLE) return CLAIM.messages.length;
      if (cmd === CMD.PEER_INBOX_PENDING) return [];
      return null;
    });
  }

  const deliverOnSave = (options: { onUserSegmentSaved?: () => void }) =>
    options.onUserSegmentSaved?.();

  beforeEach(() => {
    vi.useFakeTimers();
    invokeCmd.mockReset();
    sendMessage.mockReset();
    hostHandlers.length = 0;
    hostStreams = [];
    resetPeerInboxForTests();
    useChatStore.setState({
      threads: [thread(THREAD)],
      segmentsByThread: { [THREAD]: [] },
      errorNoticeByThread: {},
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
      refreshThreadList: vi.fn(async () => undefined),
    });
  });

  afterEach(() => vi.useRealTimers());

  it("holds three letters while streaming, then sends them once, in order, as one turn", async () => {
    useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "t", streamId: "s" } } });
    inboxUntilDelivered();
    sendMessage.mockImplementation(deliverOnSave);
    const dispose = installPeerInboxDeliverer();
    for (let i = 0; i < BODIES.length; i += 1) {
      hostHandlers[0]({ payload: { thread_id: THREAD } });
      await vi.advanceTimersByTimeAsync(PEER_BUSY_RETRY_MS);
    }
    expect(claimCalls()).toHaveLength(0);
    expect(sendMessage).not.toHaveBeenCalled();

    useChatStore.setState({ streamingByThread: {} });
    await vi.advanceTimersByTimeAsync(PEER_BUSY_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0]).toMatchObject({
      displayContent: BODIES.join(PEER_BODY_SEPARATOR),
      peerMessages: CLAIM.messages,
    });
    expect(deliveredSettles()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: true }]);

    await vi.advanceTimersByTimeAsync(PEER_BUSY_RETRY_MS * 3);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(deliveredSettles()).toHaveLength(1);
    dispose();
  });

  it("soft-rejects a stream-active send, then redelivers once with no leftovers", async () => {
    inboxUntilDelivered();
    sendMessage
      .mockImplementationOnce((options: { onRejected?: (reason?: string) => void }) =>
        options.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE),
      )
      .mockImplementation(deliverOnSave);
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(SETTLE_TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: false }]);

    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(deliveredSettles()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS * 5);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(deliveredSettles()).toHaveLength(1);
    const state = useChatStore.getState();
    expect(state.segmentsByThread[THREAD]).toEqual([]);
    expect(state.errorNoticeByThread[THREAD]).toBeUndefined();
  });

  it("does not claim while the Host still holds a stream for the thread", async () => {
    hostStreams = [{ thread_id: THREAD, stream_id: "old" }];
    inboxUntilDelivered();
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS * 3);
    expect(claimCalls()).toHaveLength(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  /** 发出后写入本轮流态，却一直等不到送达确认。 */
  const startWithoutConfirming = () =>
    sendMessage.mockImplementation(() =>
      useChatStore.setState({
        streamingByThread: { [THREAD]: { turnId: "a", streamId: OWN_STREAM } },
      }),
    );

  it("settles as delivered on timeout when the Host is still running this turn", async () => {
    inboxUntilDelivered();
    startWithoutConfirming();
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(SETTLE_TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    hostStreams = [{ thread_id: THREAD, stream_id: OWN_STREAM }];

    await vi.advanceTimersByTimeAsync(PEER_SAVE_TIMEOUT_MS);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: true }]);
    expect(sendMessage.mock.calls[0][0].isAbandoned()).toBe(true);
  });

  it("releases the claim on timeout when this turn is not running on the Host", async () => {
    inboxUntilDelivered();
    startWithoutConfirming();
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(SETTLE_TICK_MS);
    hostStreams = [{ thread_id: "other", stream_id: "other-stream" }];

    await vi.advanceTimersByTimeAsync(PEER_SAVE_TIMEOUT_MS);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: false }]);
  });
});
