import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeerMessageView } from "../../generated/commands";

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
  PEER_BODY_SEPARATOR,
  PEER_BUSY_RETRY_MS,
  PEER_MAX_CONSECUTIVE_ERRORS,
  PEER_SAVE_TIMEOUT_MS,
  PEER_SETTLE_RETRIES,
  PEER_SETTLE_RETRY_MS,
  PEER_STREAM_ACTIVE_RETRY_MS,
  SYSTEM_ORIGIN_PEER_MESSAGE,
} = await import("./constants");
const { SEND_REJECT_REASON } = await import("../../entities/chat/segmentTypes");
const { ensurePeerDelivery, installPeerInboxDeliverer, resetPeerInboxForTests } =
  await import("./peerInboxDeliverer");

const THREAD = "thread-b";

const message = (id: string, body: string): PeerMessageView => ({
  id,
  chain_id: "chain-1",
  from_thread_id: "thread-a",
  from_title: "A",
  from_workspace_uuid: null,
  to_thread_id: THREAD,
  in_reply_to: null,
  hop: 1,
  body,
  created_at_ms: 1,
});

const CLAIM = {
  claim_id: "pc1",
  thread_id: THREAD,
  content: "<peer-message>…</peer-message>",
  messages: [message("pm_1", "你好"), message("pm_2", "第二封")],
};

const settleCalls = () =>
  invokeCmd.mock.calls.filter(([name]) => name === CMD.PEER_INBOX_SETTLE).map(([, a]) => a);
const claimCalls = () => invokeCmd.mock.calls.filter(([name]) => name === CMD.PEER_INBOX_CLAIM);

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5));
}

const thread = (id: string) => ({ id, title: id, createdAt: 1, updatedAt: 1, cacheEpoch: 1 });

describe("peer inbox deliverer", () => {
  const sendMessage = vi.fn();
  const refreshThreadList = vi.fn(async () => undefined);

  beforeEach(() => {
    invokeCmd.mockReset();
    sendMessage.mockReset();
    refreshThreadList.mockReset();
    refreshThreadList.mockResolvedValue(undefined);
    unlisten.mockReset();
    hostHandlers.length = 0;
    resetPeerInboxForTests();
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

  function claimOnce(onClaim?: () => void) {
    let claimed = false;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.PEER_INBOX_CLAIM) {
        if (claimed) return null;
        claimed = true;
        onClaim?.();
        return CLAIM;
      }
      if (cmd === CMD.PEER_INBOX_SETTLE) return 2;
      if (cmd === CMD.PEER_INBOX_PENDING) return [];
      return null;
    });
  }

  /** 信箱里一直有这封信，直到结算为已送达；Host 活动流表由 `hostBusy()` 决定。 */
  function inboxUntilDelivered(hostBusy: () => boolean) {
    invokeCmd.mockImplementation(async (cmd: string, args?: { delivered?: boolean }) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        return hostBusy() ? [{ thread_id: THREAD, stream_id: "old" }] : [];
      }
      if (cmd === CMD.PEER_INBOX_CLAIM) {
        const delivered = settleCalls().some((a) => (a as { delivered: boolean }).delivered);
        return delivered ? null : CLAIM;
      }
      if (cmd === CMD.PEER_INBOX_SETTLE) return args?.delivered ? 2 : 0;
      if (cmd === CMD.PEER_INBOX_PENDING) return [];
      return null;
    });
  }

  it("does not claim while the Host still holds a stream although the UI is idle", async () => {
    vi.useFakeTimers();
    let busy = true;
    inboxUntilDelivered(() => busy);
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS * 3);
    expect(claimCalls()).toHaveLength(0);
    expect(sendMessage).not.toHaveBeenCalled();
    busy = false;
    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("releases the claim without sending when the Host turns busy after the claim", async () => {
    vi.useFakeTimers();
    let busy = false;
    inboxUntilDelivered(() => busy);
    const claim = invokeCmd.getMockImplementation()!;
    invokeCmd.mockImplementation(async (cmd: string, args?: { delivered?: boolean }) => {
      if (cmd === CMD.PEER_INBOX_CLAIM && claimCalls().length === 1) busy = true;
      return claim(cmd, args);
    });
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(100);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: false }]);
  });

  it("backs off after an active-stream rejection and redelivers exactly once", async () => {
    vi.useFakeTimers();
    inboxUntilDelivered(() => false);
    sendMessage
      .mockImplementationOnce((options: { onRejected?: (reason?: string) => void }) =>
        options.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE),
      )
      .mockImplementation((options: { onUserSegmentSaved?: () => void }) =>
        options.onUserSegmentSaved?.(),
      );
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(100);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: false }]);

    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(settleCalls()).toEqual([
      { threadId: THREAD, claimId: "pc1", delivered: false },
      { threadId: THREAD, claimId: "pc1", delivered: true },
    ]);

    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS * 5);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it("does not park after repeated active-stream rejections", async () => {
    vi.useFakeTimers();
    let rejections = 0;
    inboxUntilDelivered(() => false);
    sendMessage.mockImplementation(
      (options: { onRejected?: (r?: string) => void; onUserSegmentSaved?: () => void }) => {
        if (rejections < PEER_MAX_CONSECUTIVE_ERRORS + 1) {
          rejections += 1;
          options.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE);
        } else options.onUserSegmentSaved?.();
      },
    );
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(
      PEER_STREAM_ACTIVE_RETRY_MS * (PEER_MAX_CONSECUTIVE_ERRORS + 3),
    );
    expect(sendMessage).toHaveBeenCalledTimes(PEER_MAX_CONSECUTIVE_ERRORS + 2);
    expect(settleCalls().filter((a) => (a as { delivered: boolean }).delivered)).toHaveLength(1);
  });

  it("claims, sends a peer_message turn and settles as delivered once saved", async () => {
    claimOnce();
    ensurePeerDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);
    const options = sendMessage.mock.calls[0][0];
    expect(options).toMatchObject({
      threadId: THREAD,
      content: CLAIM.content,
      displayContent: `你好${PEER_BODY_SEPARATOR}第二封`,
      peerMessages: CLAIM.messages,
      chatMode: "agent",
      systemOrigin: SYSTEM_ORIGIN_PEER_MESSAGE,
    });
    expect(settleCalls()).toEqual([]);
    options.onUserSegmentSaved();
    await waitFor(() => claimCalls().length >= 2);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: true }]);
    // 送达后再看一次是否还有信，没有就结束。
    expect(claimCalls()).toHaveLength(2);
  });

  it("does not claim while the thread is answering", async () => {
    vi.useFakeTimers();
    useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "t", streamId: "s" } } });
    claimOnce();
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(PEER_BUSY_RETRY_MS * 3);
    expect(claimCalls()).toHaveLength(0);
    useChatStore.setState({ streamingByThread: {} });
    await vi.advanceTimersByTimeAsync(PEER_BUSY_RETRY_MS);
    expect(claimCalls().length).toBeGreaterThan(0);
  });

  it("releases the claim without sending when the thread got busy meanwhile", async () => {
    vi.useFakeTimers();
    claimOnce(() =>
      useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "q", streamId: "q" } } }),
    );
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: false }]);
  });

  it("releases the claim right away when the send is rejected", async () => {
    vi.useFakeTimers();
    claimOnce();
    sendMessage.mockImplementation((options: { onRejected?: () => void }) =>
      options.onRejected?.(),
    );
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(100);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: false }]);
  });

  it("abandons a send that never saves before the timeout", async () => {
    vi.useFakeTimers();
    claimOnce();
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(PEER_SAVE_TIMEOUT_MS + 100);
    const options = sendMessage.mock.calls[0][0];
    expect(options.isAbandoned()).toBe(true);
    options.onUserSegmentSaved();
    await vi.advanceTimersByTimeAsync(100);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "pc1", delivered: false }]);
  });

  function settleFailing(retryable: boolean) {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.PEER_INBOX_CLAIM) return settleCalls().length === 0 ? CLAIM : null;
      if (cmd === CMD.PEER_INBOX_SETTLE) {
        throw new CommandError({ code: "PEER_STORE", message: "down", retryable });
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
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(PEER_SETTLE_RETRY_MS * 5);
    expect(settleCalls()).toHaveLength(1 + PEER_SETTLE_RETRIES);
  });

  it("does not retry a settle failure that is not transient", async () => {
    vi.useFakeTimers();
    settleFailing(false);
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(PEER_SETTLE_RETRY_MS * 5);
    expect(settleCalls()).toHaveLength(1);
  });

  it("refreshes the thread list before claiming for an unknown thread", async () => {
    useChatStore.setState({ threads: [] });
    claimOnce();
    refreshThreadList.mockImplementation(async () => {
      useChatStore.setState({ threads: [thread(THREAD)] });
    });
    ensurePeerDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);
    expect(refreshThreadList).toHaveBeenCalledTimes(1);
    expect(claimCalls()).toHaveLength(1);
  });

  it("skips claiming when the thread stays unknown after refresh", async () => {
    useChatStore.setState({ threads: [] });
    claimOnce();
    ensurePeerDelivery(THREAD);
    await waitFor(() => refreshThreadList.mock.calls.length > 0);
    await new Promise((r) => setTimeout(r, 20));
    expect(claimCalls()).toHaveLength(0);
  });

  it("delivers on PEER_INBOX_CHANGED and on startup pending, and cleans up", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.PEER_INBOX_PENDING) return ["thread-p"];
      return null;
    });
    useChatStore.setState({ threads: [thread(THREAD), thread("thread-p")] });
    const dispose = installPeerInboxDeliverer();
    await waitFor(() => claimCalls().length > 0);
    expect(claimCalls()[0][1]).toEqual({ threadId: "thread-p" });
    hostHandlers[0]({ payload: { thread_id: THREAD } });
    await waitFor(() => claimCalls().length > 1);
    expect(claimCalls()[1][1]).toEqual({ threadId: THREAD });
    dispose();
    await waitFor(() => unlisten.mock.calls.length > 0);
    expect(unlisten).toHaveBeenCalled();
  });

  it("asks for pending deliveries again when a thread turns idle", async () => {
    useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "t", streamId: "s" } } });
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.PEER_INBOX_PENDING ? [] : null,
    );
    const dispose = installPeerInboxDeliverer();
    const pendingCount = () =>
      invokeCmd.mock.calls.filter(([name]) => name === CMD.PEER_INBOX_PENDING).length;
    await waitFor(() => pendingCount() === 1);
    useChatStore.setState({ streamingByThread: {} });
    await waitFor(() => pendingCount() === 2);
    expect(pendingCount()).toBe(2);
    dispose();
  });
});
