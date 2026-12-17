/**
 * 撤回无回答的一轮：界面先行（同步隐去、暂停队列），后台按前端 stream_id 取消并确认后才截断落盘；
 * 后台失败时撤销隐去、恢复队列并提示，片段不被截断。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { initI18n } from "../../i18n";
import { useChatStore } from "../chatStore";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { createSegment } from "../renderTurns";
import { markThreadHydrated } from "../chatHydrationGate";
import {
  deferUntilWithdrawn,
  hideWithdrawingSegments,
  useTurnWithdrawalStore,
} from "../turnWithdrawalStore";
import { useSystemReminderStore } from "../../features/system-reminders/systemReminderStore";
import {
  lastTurnAborted,
  resetAbortedTurns,
} from "../../features/desktop-notification/abortedTurns";
import { WITHDRAW_FAILED_REMINDER_ID_PREFIX } from "./turnWithdrawal";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

const THREAD_ID = "thread-wd";
const USER_TURN_ID = "turn-user-wd";
const ASSISTANT_TURN_ID = "turn-assistant-wd";
const STREAM_ID = "stream-wd";
const USER_TEXT = "刚发出的问题";

type AbortReply = { found: boolean; accepted: boolean; final_state: string };

function seed(): void {
  useChatStore.setState({
    threads: [{ id: THREAD_ID, title: "T", createdAt: 1, updatedAt: 1, cacheEpoch: 2 }],
    activeThreadId: THREAD_ID,
    hydratedRevisionByThread: { [THREAD_ID]: 0 },
    segmentsByThread: {
      [THREAD_ID]: [
        createSegment(THREAD_ID, "turn-user-0", 1, "user", "user", "更早的问题"),
        createSegment(THREAD_ID, "turn-assistant-0", 2, "assistant", "assistant_final", "回答"),
        createSegment(THREAD_ID, USER_TURN_ID, 3, "user", "user", USER_TEXT),
        createSegment(THREAD_ID, ASSISTANT_TURN_ID, 4, "assistant", "assistant_final", ""),
      ],
    },
    renderPagesByThread: {},
    streamingByThread: { [THREAD_ID]: { streamId: STREAM_ID, turnId: ASSISTANT_TURN_ID } },
    statusTextByThread: {},
    completedUnreadThreadIds: [],
  });
}

function mockHost(abort: () => Promise<AbortReply>): void {
  invokeCmdMock.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.AGENT_ABORT_STREAM) return abort();
    if (cmd === CMD.AGENT_ACTIVE_STREAMS) return [];
    if (cmd === CMD.THREAD_LIST) return [{ id: THREAD_ID, cache_epoch: 2 }];
    return undefined;
  });
}

function visibleSeqNos(): number[] {
  const pending = useTurnWithdrawalStore.getState().pendingByThread[THREAD_ID];
  return hideWithdrawingSegments(useChatStore.getState().segmentsByThread[THREAD_ID], pending).map(
    (segment) => segment.seqNo,
  );
}

function canonicalSeqNos(): number[] {
  return useChatStore.getState().segmentsByThread[THREAD_ID].map((segment) => segment.seqNo);
}

function failureReminder() {
  return useSystemReminderStore
    .getState()
    .reminders.find((item) => item.id === `${WITHDRAW_FAILED_REMINDER_ID_PREFIX}${THREAD_ID}`);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.clearAllMocks();
  markThreadHydrated(THREAD_ID);
  useTurnWithdrawalStore.setState({ pendingByThread: {} });
  useQueuedMessageStore.setState({ pausedByThread: {}, restoredByThread: {} });
  useSystemReminderStore.getState().reset();
  resetAbortedTurns();
  seed();
});

afterEach(() => {
  useSystemReminderStore.getState().reset();
});

describe("撤回：界面先行", () => {
  it("刚发送窗口期（Host 未登记流）：同步隐去并暂停队列，按前端 stream_id 取消", async () => {
    let settleAbort: (reply: AbortReply) => void = () => {};
    mockHost(
      () =>
        new Promise<AbortReply>((resolve) => {
          settleAbort = resolve;
        }),
    );

    const withdrawal = useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID);

    // 调用返回时尚无任何 IPC 落定，界面已隐去这一轮及之后，片段本身未删。
    expect(visibleSeqNos()).toEqual([1, 2]);
    expect(canonicalSeqNos()).toEqual([1, 2, 3, 4]);
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD_ID]).toBe(true);

    await vi.waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_ABORT_STREAM, {
        streamId: STREAM_ID,
        reason: undefined,
      }),
    );
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.AGENT_ACTIVE_STREAMS);
    settleAbort({ found: false, accepted: true, final_state: "cancel_pending_registration" });

    await expect(withdrawal).resolves.toBe(USER_TEXT);
    expect(canonicalSeqNos()).toEqual([1, 2]);
    expect(useTurnWithdrawalStore.getState().pendingByThread[THREAD_ID]).toBeUndefined();
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined();
    expect(failureReminder()).toBeUndefined();
  });

  it("流已开始（Host 确认 cancelled）：后台完成截断与边界落盘", async () => {
    mockHost(async () => ({ found: true, accepted: true, final_state: "cancelled" }));

    const withdrawal = useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID);
    expect(visibleSeqNos()).toEqual([1, 2]);

    await expect(withdrawal).resolves.toBe(USER_TEXT);
    expect(canonicalSeqNos()).toEqual([1, 2]);
    const commands = invokeCmdMock.mock.calls.map(([cmd]) => cmd);
    expect(commands.indexOf(CMD.AGENT_ABORT_STREAM)).toBeLessThan(
      commands.indexOf(CMD.THREAD_UPDATE),
    );
    const save = invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_SAVE).pop();
    expect(String(save?.[1].data)).not.toContain(USER_TURN_ID);
    expect(useChatStore.getState().threads[0].cacheBoundaryPending).toMatchObject({
      reason: "withdraw",
    });
    // 撤回中止了这一轮：队列保持暂停，不自动发出排队消息。
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD_ID]).toBe(true);
    // 这条流没有收尾帧，撤回时记下「被中止」，手机推送据此不推。
    expect(lastTurnAborted(THREAD_ID)).toBe(true);
  });

  it("撤回在途时同一对话再次撤回不重复发起", async () => {
    mockHost(() => new Promise<AbortReply>(() => {}));
    void useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID);

    await expect(useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID)).resolves.toBe("");
    await vi.waitFor(() => expect(invokeCmdMock).toHaveBeenCalled());
    expect(invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.AGENT_ABORT_STREAM)).toHaveLength(
      1,
    );
  });
});

describe("撤回：后台失败时恢复", () => {
  it("Host 只确认 cancellation_requested：这一轮恢复显示、队列恢复、给出提示、不截断", async () => {
    mockHost(async () => ({ found: true, accepted: true, final_state: "cancellation_requested" }));

    const withdrawal = useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID);
    expect(visibleSeqNos()).toEqual([1, 2]);

    await expect(withdrawal).rejects.toThrow("Host 未确认流已停止");
    expect(visibleSeqNos()).toEqual([1, 2, 3, 4]);
    expect(canonicalSeqNos()).toEqual([1, 2, 3, 4]);
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD_ID]).toBe(false);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeDefined();
    // 流没停，这一轮还在跑：不记「被中止」。
    expect(lastTurnAborted(THREAD_ID)).toBe(false);
    expect(failureReminder()?.title).toBe("撤回失败，消息已恢复");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.THREAD_MESSAGES_SAVE, expect.anything());
  });

  it("取消命令抛错：同样恢复并提示", async () => {
    mockHost(async () => {
      throw new Error("ipc down");
    });

    await expect(useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID)).rejects.toThrow(
      "ipc down",
    );
    expect(visibleSeqNos()).toEqual([1, 2, 3, 4]);
    expect(canonicalSeqNos()).toEqual([1, 2, 3, 4]);
    expect(failureReminder()).toBeDefined();
  });

  it("取消已确认但边界落盘失败：恢复显示，收掉已停止流的流式态，队列保持暂停", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ABORT_STREAM) {
        return { found: true, accepted: true, final_state: "cancelled" };
      }
      if (cmd === CMD.THREAD_LIST) return [{ id: THREAD_ID, cache_epoch: 2 }];
      if (cmd === CMD.THREAD_UPDATE) throw new Error("disk full");
      return undefined;
    });

    await expect(useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID)).rejects.toThrow(
      "disk full",
    );
    expect(visibleSeqNos()).toEqual([1, 2, 3, 4]);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined();
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD_ID]).toBe(true);
    expect(failureReminder()).toBeDefined();
  });
});

describe("撤回在途时发送", () => {
  it("撤回成功后才发出，失败则拒发", async () => {
    let settleAbort: (reply: AbortReply) => void = () => {};
    mockHost(
      () =>
        new Promise<AbortReply>((resolve) => {
          settleAbort = resolve;
        }),
    );
    const withdrawal = useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID);
    const resend = vi.fn();
    const reject = vi.fn();
    expect(deferUntilWithdrawn(THREAD_ID, resend, reject)).toBe(true);
    expect(resend).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(invokeCmdMock).toHaveBeenCalled());
    settleAbort({ found: true, accepted: true, final_state: "cancellation_requested" });
    await expect(withdrawal).rejects.toThrow();
    await vi.waitFor(() => expect(reject).toHaveBeenCalledTimes(1));
    expect(resend).not.toHaveBeenCalled();
    expect(deferUntilWithdrawn(THREAD_ID, resend, reject)).toBe(false);
  });
});
