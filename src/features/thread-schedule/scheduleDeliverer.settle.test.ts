/**
 * 投递器按宿主 H3 结算表的分支：一直忙 / 窗口要关 → released（不是终态，之后可重新认领）；
 * 发送回 `THREAD_SCHEDULE_RUN_NOT_CLAIMED` → 丢掉本地认领、不结算；其余拒发 → failed 带宿主码；
 * 定时行停止 → cancelled（优先于硬例外与错误条）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendMessageOptions } from "../../entities/chat/segmentTypes";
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
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: () => Promise.resolve(() => undefined),
}));

const { useChatStore } = await import("../../stores/chatStore");
const { logger } = await import("../../platform/log");
const { FRONTEND_LOG_LEVEL } = await import("../../platform/frontendLogConstants");
const { CMD } = await import("../../platform/commands");
const { PEER_STREAM_ACTIVE_RETRY_MS } = await import("../peer-inbox/constants");
const C = await import("./constants");
const { installScheduleDeliverer, refreshPendingRuns, resetScheduleDelivererForTests } =
  await import("./scheduleDeliverer");
const { stopScheduledRun } = await import("./runWatcher");

const THREAD = "t1";
const STREAM = "s1";
const TURN = "a1";
const HOST_CODE = "MODEL_GATE_REJECTED";

function makeRun(over: Partial<ThreadScheduleRunDto> = {}): ThreadScheduleRunDto {
  return {
    id: "tsr_1",
    schedule_id: "ts_1",
    source_thread_id: THREAD,
    exec_thread_id: null,
    title_snapshot: "日报",
    prompt_snapshot: "汇总今天的提交",
    target: C.SCHEDULE_TARGET.ORIGIN_THREAD,
    permission_profile: "read-only",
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

let hostBusy = false;
const calls = (cmd: string) => invokeCmd.mock.calls.filter(([n]) => n === cmd).map(([, a]) => a);
const flush = () => vi.advanceTimersByTimeAsync(0);
type SendOptions = Pick<SendMessageOptions, "onUserSegmentSaved" | "onRejected">;
const rejectWith = (errorCode: string) =>
  vi.fn((o: SendOptions) => o.onRejected?.(undefined, errorCode));

describe("schedule deliverer settlement table", () => {
  const stopStreaming = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    invokeCmd.mockReset();
    resetScheduleDelivererForTests();
    hostBusy = false;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.THREAD_SCHEDULE_PENDING) return [makeRun()];
      if (cmd === CMD.THREAD_SCHEDULE_CLAIM) return { claimed: true, run: makeRun() };
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        const busy = hostBusy && calls(CMD.THREAD_SCHEDULE_CLAIM).length > 0;
        return busy ? [{ thread_id: THREAD, stream_id: "u" }] : [];
      }
      if (cmd === CMD.AGENT_ABORT_STREAM) return { found: true, final_state: "cancelling" };
      return null;
    });
    stopStreaming.mockReset();
    useChatStore.setState({
      threads: [{ id: THREAD, title: THREAD, createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
      streamingByThread: {},
      segmentsByThread: {},
      errorNoticeByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      stopStreaming,
      refreshThreadList: vi.fn(async () => undefined),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("对话一直忙到持有上限：结算 released，之后还能重新认领", async () => {
    hostBusy = true;
    const sendMessage = vi.fn();
    useChatStore.setState({ sendMessage });
    await refreshPendingRuns();
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(C.SCHEDULE_CLAIM_HOLD_MAX_MS);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)).toEqual([
      expect.objectContaining({ runId: "tsr_1", outcome: C.RUN_OUTCOME.RELEASED }),
    ]);
    hostBusy = false;
    await vi.advanceTimersByTimeAsync(PEER_STREAM_ACTIVE_RETRY_MS * 2);
    await refreshPendingRuns();
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(2);
  });

  it("窗口要关：已认领未发出的运行放回队列", async () => {
    hostBusy = true;
    useChatStore.setState({ sendMessage: vi.fn() });
    vi.stubGlobal("window", new EventTarget());
    const dispose = installScheduleDeliverer();
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(1);
    window.dispatchEvent(new Event("beforeunload"));
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)).toEqual([
      expect.objectContaining({ runId: "tsr_1", outcome: C.RUN_OUTCOME.RELEASED }),
    ]);
    dispose();
  });

  it("发送回 RUN_NOT_CLAIMED：丢掉本地认领、不结算，下次重新认领", async () => {
    const sendMessage = rejectWith(C.SCHEDULE_ERROR_CODE.RUN_NOT_CLAIMED);
    useChatStore.setState({ sendMessage });
    await refreshPendingRuns();
    await flush();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)).toHaveLength(0);
    await refreshPendingRuns();
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_CLAIM)).toHaveLength(2);
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)).toHaveLength(0);
  });

  it("RUN_NOT_CLAIMED 每次都在 host.log 记一条 info，带 schedule / run / thread 与错误码", async () => {
    const hostTrace = vi.spyOn(logger, "hostTrace").mockImplementation(() => undefined);
    useChatStore.setState({ sendMessage: rejectWith(C.SCHEDULE_ERROR_CODE.RUN_NOT_CLAIMED) });
    await refreshPendingRuns();
    await flush();
    await refreshPendingRuns();
    await flush();
    const fields = {
      [C.SCHEDULE_LOG_FIELD.SCHEDULE_ID]: "ts_1",
      [C.SCHEDULE_LOG_FIELD.RUN_ID]: "tsr_1",
      [C.SCHEDULE_LOG_FIELD.THREAD_ID]: THREAD,
      [C.SCHEDULE_LOG_FIELD.ERROR_CODE]: C.SCHEDULE_ERROR_CODE.RUN_NOT_CLAIMED,
    };
    expect(hostTrace).toHaveBeenCalledTimes(2);
    for (const call of hostTrace.mock.calls) {
      expect(call).toEqual([FRONTEND_LOG_LEVEL.INFO, expect.any(String), fields]);
    }
    hostTrace.mockRestore();
  });

  it("其余拒发不走 NOT_CLAIMED 的静默日志", async () => {
    const hostTrace = vi.spyOn(logger, "hostTrace").mockImplementation(() => undefined);
    useChatStore.setState({ sendMessage: rejectWith(HOST_CODE) });
    await refreshPendingRuns();
    await flush();
    expect(hostTrace).not.toHaveBeenCalled();
    hostTrace.mockRestore();
  });

  it("其余拒发：结算 failed 并带宿主错误码", async () => {
    useChatStore.setState({ sendMessage: rejectWith(HOST_CODE) });
    await refreshPendingRuns();
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)).toEqual([
      expect.objectContaining({ outcome: C.RUN_OUTCOME.FAILED, errorCode: HOST_CODE }),
    ]);
  });

  it("定时行停止：即使本轮有硬例外与错误条也结算 cancelled", async () => {
    useChatStore.setState({
      sendMessage: vi.fn((o: SendOptions) => {
        useChatStore.setState({
          streamingByThread: { [THREAD]: { turnId: TURN, streamId: STREAM } },
        });
        o.onUserSegmentSaved?.("seg-1");
      }),
    });
    await refreshPendingRuns();
    await flush();
    stopScheduledRun(THREAD);
    const receipt = `Error: [${C.UNATTENDED_HARD_EXCEPTION_BLOCKED}] kind=install x`;
    useChatStore.setState({
      streamingByThread: {},
      segmentsByThread: {
        [THREAD]: [
          {
            id: "r",
            threadId: THREAD,
            turnId: TURN,
            seqNo: 1,
            createdAt: 1,
            role: "tool",
            segType: "tool_result",
            content: receipt,
          },
        ],
      },
      errorNoticeByThread: {
        [THREAD]: {
          detail: { code: HOST_CODE, message: "rejected" },
          decision: {},
          streamId: STREAM,
        } as never,
      },
    });
    await flush();
    expect(calls(CMD.THREAD_SCHEDULE_SETTLE)).toEqual([
      expect.objectContaining({ outcome: C.RUN_OUTCOME.CANCELLED, errorCode: null }),
    ]);
  });
});
