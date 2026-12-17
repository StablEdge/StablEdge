import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadScheduleRunDto } from "../../generated/commands";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => ({ token: "scope" }),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));
type Handler = (event: { payload: Record<string, unknown> }) => void;
const handlers = new Map<string, Handler>();
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: (name: string, handler: Handler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => undefined);
  },
}));

const { useChatStore } = await import("../../stores/chatStore");
const { CMD } = await import("../../platform/commands");
const { EVENT } = await import("../../platform/events");
const { CommandError } = await import("../../platform/invoke");
const { PEER_BUSY_RETRY_MS, PEER_STREAM_ACTIVE_RETRY_MS } = await import("../peer-inbox/constants");
const C = await import("./constants");
const { SYSTEM_ORIGIN_SCHEDULED_TASK } = await import("../chat/system-turn/constants");
const { installScheduleDeliverer, refreshPendingRuns, resetScheduleDelivererForTests } =
  await import("./scheduleDeliverer");
const { stopScheduledRun } = await import("./runWatcher");
const { parseScheduledTurnText } = await import("./scheduledTurnText");
const { useThreadScheduleStore } = await import("./threadScheduleStore");

const THREAD = "t1";
const STREAM = "s1";
const TURN = "a1";
const SCOPE = { token: "scope" };

function makeRun(over: Partial<ThreadScheduleRunDto> = {}): ThreadScheduleRunDto {
  return {
    id: "tsr_1",
    schedule_id: "ts_1",
    source_thread_id: THREAD,
    exec_thread_id: null,
    title_snapshot: "日报",
    prompt_snapshot: "汇总今天的提交",
    target: C.SCHEDULE_TARGET.ORIGIN_THREAD,
    permission_profile: "workspace-write",
    due_at: 1,
    started_at: null,
    finished_at: null,
    status: C.RUN_STATUS.QUEUED,
    delayed: false,
    error_code: null,
    attention_reason: [],
    summary: null,
    unread: false,
    ...over,
  };
}

let pending: ThreadScheduleRunDto[] = [];
let claimImpl: (runId: string) => unknown = () => null;
const calls = (cmd: string) => invokeCmd.mock.calls.filter(([n]) => n === cmd).map(([, a]) => a);
const thread = (id: string) => ({ id, title: id, createdAt: 1, updatedAt: 1, cacheEpoch: 1 });
const flush = () => vi.advanceTimersByTimeAsync(0);

/** 模拟 Host 登记本轮流：写入在途流态后回调送达。 */
function sendRegisters(threadId = THREAD) {
  return vi.fn((o: { onUserSegmentSaved?: (id: string) => void }) => {
    useChatStore.setState({
      streamingByThread: { [threadId]: { turnId: TURN, streamId: STREAM } },
    });
    o.onUserSegmentSaved?.("seg-1");
  });
}

function endTurn(threadId: string, segments: Array<Record<string, unknown>> = [], notice?: object) {
  useChatStore.setState({
    streamingByThread: {},
    segmentsByThread: { [threadId]: segments as never },
    errorNoticeByThread: notice ? { [threadId]: notice as never } : {},
  });
}

const seg = (segType: string, content: string, turnId = TURN) => ({
  id: `${segType}-${content.length}`,
  threadId: THREAD,
  turnId,
  seqNo: 1,
  createdAt: 1,
  role: "assistant",
  segType,
  content,
});

describe("schedule deliverer", () => {
  let sendMessage = sendRegisters();
  const stopStreaming = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    invokeCmd.mockReset();
    handlers.clear();
    resetScheduleDelivererForTests();
    pending = [makeRun()];
    claimImpl = () => ({ claimed: true, run: { ...makeRun(), status: C.RUN_STATUS.CLAIMED } });
    invokeCmd.mockImplementation(async (cmd: string, args: { runId?: string }) => {
      if (cmd === CMD.THREAD_SCHEDULE_PENDING) return pending;
      if (cmd === CMD.THREAD_SCHEDULE_CLAIM) return claimImpl(args.runId ?? "");
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) return [];
      if (cmd === CMD.AGENT_ABORT_STREAM) return { found: true, final_state: "cancelling" };
      return null;
    });
    sendMessage = sendRegisters();
    stopStreaming.mockReset();
    useChatStore.setState({
      threads: [thread(THREAD)],
      streamingByThread: {},
      segmentsByThread: {},
      errorNoticeByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
      stopStreaming,
      refreshThreadList: vi.fn(async () => undefined),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("认领后以无人值守定时轮发出，轮结束结算成功并带摘要", async () => {
    pending = [makeRun({ delayed: true })];
    claimImpl = () => ({ claimed: true, run: makeRun({ delayed: true }) });
    await refreshPendingRuns();
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toEqual([{ runId: "tsr_1", scopeToken: SCOPE }]);
    const options = sendMessage.mock.calls[0][0] as Record<string, unknown>;
    expect(options).toMatchObject({
      threadId: THREAD,
      content: "汇总今天的提交",
      systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK,
      unattended: true,
      unattendedProfile: "workspace-write",
      scheduleRunId: "tsr_1",
    });
    expect(parseScheduledTurnText(String(options.displayContent))).toEqual({
      title: "日报",
      delayed: true,
      prompt: "汇总今天的提交",
    });
    expect(useThreadScheduleStore.getState().activeRunByThread[THREAD]?.runId).toBe("tsr_1");
    endTurn(THREAD, [seg("assistant_final", "今天合入 3 个提交")]);
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)).toEqual([
      {
        runId: "tsr_1",
        outcome: C.RUN_OUTCOME.SUCCEEDED,
        errorCode: null,
        attentionReason: null,
        summary: "今天合入 3 个提交",
        scopeToken: SCOPE,
      },
    ]);
    expect(useThreadScheduleStore.getState().activeRunByThread[THREAD]).toBeUndefined();
  });

  it("对话正忙时不认领，空闲后再投", async () => {
    useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "u", streamId: "u" } } });
    await refreshPendingRuns();
    await vi.advanceTimersByTimeAsync(PEER_BUSY_RETRY_MS * 2);
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(0);
    useChatStore.setState({ streamingByThread: {} });
    await vi.advanceTimersByTimeAsync(PEER_BUSY_RETRY_MS);
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("认领后对话又忙起来：保留已认领的运行，空闲后直接发、不重复认领", async () => {
    let hostBusy = true;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.THREAD_SCHEDULE_PENDING) return pending;
      if (cmd === CMD.THREAD_SCHEDULE_CLAIM) return claimImpl("tsr_1");
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        const busy = hostBusy && calls(CMD.THREAD_SCHEDULE_CLAIM).length > 0;
        return busy ? [{ thread_id: THREAD, stream_id: "u" }] : [];
      }
      return null;
    });
    await refreshPendingRuns();
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(1);
    expect(sendMessage).not.toHaveBeenCalled();
    hostBusy = false;
    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS * 2);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(1);
  });

  it("认领落空或原对话已删时跳过，不发也不结算", async () => {
    pending = [makeRun(), makeRun({ id: "tsr_2" })];
    claimImpl = (runId) => {
      if (runId === "tsr_1") return { claimed: false, run: null };
      throw new CommandError({
        code: C.SCHEDULE_ERROR_CODE.TARGET_MISSING,
        message: "gone",
        retryable: false,
      });
    };
    await refreshPendingRuns();
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(2);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)).toHaveLength(0);
    await refreshPendingRuns();
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(2);
  });

  it("超过运行上限：中止本轮并结算失败，流结束后不再重复结算", async () => {
    await refreshPendingRuns();
    await flush();
    await vi.advanceTimersByTimeAsync(C.SCHEDULE_RUN_TIMEOUT_MS);
    expect(calls(CMD.AGENT_ABORT_STREAM)).toEqual([{ streamId: STREAM, reason: undefined }]);
    endTurn(THREAD);
    await flush();
    const settles = calls(CMD.THREAD_SCHEDULE_SETTLE);
    expect(settles).toHaveLength(1);
    expect(settles[0]).toMatchObject({
      outcome: C.RUN_OUTCOME.FAILED,
      errorCode: C.SCHEDULE_ERROR_CODE.RUN_TIMEOUT,
    });
  });

  it("重复的入队事件与焦点补拉只投一次、只结算一次", async () => {
    vi.stubGlobal("window", new EventTarget());
    const dispose = installScheduleDeliverer();
    const queued = { run_id: "tsr_1", schedule_id: "ts_1", status: C.RUN_STATUS.QUEUED };
    handlers.get(EVENT.HOST.THREAD_SCHEDULE_RUN_CHANGED)?.({
      payload: { ...queued, delayed: true },
    });
    handlers.get(EVENT.HOST.THREAD_SCHEDULE_RUN_CHANGED)?.({ payload: queued });
    window.dispatchEvent(new Event("focus"));
    await flush();
    await flush();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(1);
    endTurn(THREAD);
    window.dispatchEvent(new Event("focus"));
    await flush();
    useChatStore.setState({ segmentsByThread: {} });
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)).toHaveLength(1);
    dispose();
  });

  it("本轮出错结算失败（带错误码），硬例外被拦结算需要处理", async () => {
    pending = [makeRun()];
    await refreshPendingRuns();
    await flush();
    const detail = { code: "MODEL_UNAVAILABLE", message: "down" };
    const notice = { detail, decision: {}, streamId: STREAM };
    endTurn(THREAD, [], notice);
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)[0]).toMatchObject({
      outcome: C.RUN_OUTCOME.FAILED,
      errorCode: "MODEL_UNAVAILABLE",
    });
    pending = [makeRun({ id: "tsr_2" })];
    claimImpl = () => ({ claimed: true, run: makeRun({ id: "tsr_2" }) });
    await refreshPendingRuns();
    // 上一轮期间循环在按忙时间隔等待：到点后接着投下一条。
    await vi.advanceTimersByTimeAsync(PEER_BUSY_RETRY_MS);
    const receipt = `Error: [${C.UNATTENDED_HARD_EXCEPTION_BLOCKED}] kind=browser_login_sharing x`;
    endTurn(THREAD, [seg("tool_result", receipt), seg("tool_result", receipt)]);
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)[1]).toMatchObject({
      runId: "tsr_2",
      outcome: C.RUN_OUTCOME.NEEDS_ATTENTION,
      attentionReason: [C.HARD_EXCEPTION_KIND.BROWSER_LOGIN_SHARING],
    });
  });

  it("定时行上停止：停流并结算为取消", async () => {
    await refreshPendingRuns();
    await flush();
    stopScheduledRun(THREAD);
    expect(stopStreaming).toHaveBeenCalledWith(THREAD, "user_stop");
    endTurn(THREAD);
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)[0]).toMatchObject({
      outcome: C.RUN_OUTCOME.CANCELLED,
    });
  });

  it("去新对话的运行在循环外认领，投到宿主新建的对话", async () => {
    const run = makeRun({ target: C.SCHEDULE_TARGET.NEW_THREAD });
    pending = [run];
    claimImpl = () => ({ claimed: true, run: { ...run, exec_thread_id: "n1" } });
    useChatStore.setState({
      threads: [thread(THREAD), thread("n1")],
      sendMessage: sendRegisters("n1"),
    });
    await refreshPendingRuns();
    await flush();
    const send = useChatStore.getState().sendMessage as ReturnType<typeof vi.fn>;
    expect(send.mock.calls[0][0]).toMatchObject({ threadId: "n1", scheduleRunId: "tsr_1" });
  });
});
