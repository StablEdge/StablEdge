/**
 * 定时轮超时被自动中止的记号。前一组用真的看守（`runWatcher`）走一遍，守住这里依赖的先后顺序：
 * 超时是「流还在跑、看守先撤登记」，用户停下是「流先结束、看守再撤登记」。
 * 文案替身返回「key|名称」，这里只验选了哪条文案、名称取对了没有。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadScheduleRunDto } from "../../generated/commands";

const chat = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    state: {} as Record<string, unknown>,
    listeners,
    emit: () => [...listeners].forEach((listener) => listener()),
  };
});
const requestAbortStream = vi.hoisted(() => vi.fn());

vi.mock("../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => chat.state,
    subscribe: (listener: () => void) => {
      chat.listeners.add(listener);
      return () => {
        chat.listeners.delete(listener);
      };
    },
  },
}));
vi.mock("../../stores/chatActions/streamRecovery", () => ({ requestAbortStream }));
vi.mock("../../i18n/t", () => ({
  tNs: (_ns: string, key: string, options?: { name?: string }) =>
    options?.name === undefined ? key : `${key}|${options.name}`,
}));

import {
  RUN_OUTCOME,
  RUN_STATUS,
  SCHEDULE_ERROR_CODE,
  SCHEDULE_RUN_TIMEOUT_MS,
  SCHEDULE_TARGET,
} from "../thread-schedule/constants";
import {
  resetRunWatcherForTests,
  stopScheduledRun,
  watchScheduledRun,
} from "../thread-schedule/runWatcher";
import {
  useThreadScheduleStore,
  type ActiveScheduledRun,
} from "../thread-schedule/threadScheduleStore";
import {
  keepScheduledRunTimeout,
  resetScheduledRunTimeouts,
  takeScheduledRunTimeoutTitle,
  watchScheduledRunTimeouts,
} from "./scheduledRunTimeout";

const THREAD = "t1";
const STREAM = "s1";
const RUNTIME = { turnId: "a1", streamId: STREAM };
const SCHEDULE_NAME = "每日巡检";
const TITLE_FAILED = "threadSchedule.notify.failed.title";
const NAME_UNTITLED = "threadSchedule.notify.untitled";

function makeRun(): ThreadScheduleRunDto {
  return {
    id: "tsr_1",
    schedule_id: "ts_1",
    source_thread_id: THREAD,
    exec_thread_id: THREAD,
    title_snapshot: SCHEDULE_NAME,
    prompt_snapshot: "检查一遍服务状态",
    target: SCHEDULE_TARGET.ORIGIN_THREAD,
    permission_profile: "read-only",
    due_at: 1,
    started_at: 1,
    finished_at: null,
    status: RUN_STATUS.RUNNING,
    delayed: false,
    error_code: null,
    attention_reason: [],
    summary: null,
    unread: false,
  };
}

function activeRun(patch: Partial<ActiveScheduledRun> = {}): ActiveScheduledRun {
  return {
    runId: "tsr_1",
    scheduleId: "ts_1",
    title: SCHEDULE_NAME,
    delayed: false,
    streamId: STREAM,
    startedAt: 0,
    ...patch,
  };
}

/** 这条流结束：对话不再在跑，通知订阅方。 */
function endStream(): void {
  chat.state.streamingByThread = {};
  chat.emit();
}

/** 看守登记了一轮，随后在流还在跑时撤掉登记（超时的先后顺序）。 */
function timeOutWhileStreaming(patch: Partial<ActiveScheduledRun> = {}): void {
  const store = useThreadScheduleStore.getState();
  store.setActiveRun(THREAD, activeRun(patch));
  store.setActiveRun(THREAD, null);
}

let stopWatch: () => void = () => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  requestAbortStream.mockReset();
  requestAbortStream.mockResolvedValue({ found: true, final_state: "cancelling" });
  chat.listeners.clear();
  chat.state = {
    streamingByThread: { [THREAD]: RUNTIME },
    segmentsByThread: {},
    errorNoticeByThread: {},
    stopStreaming: vi.fn(),
  };
  useThreadScheduleStore.getState().reset();
  resetScheduledRunTimeouts();
  stopWatch = watchScheduledRunTimeouts();
});

afterEach(() => {
  stopWatch();
  resetRunWatcherForTests();
  vi.useRealTimers();
});

describe("定时轮超时的记号：跟着真的看守走", () => {
  it("跑到运行上限：看守记失败并中止这条流，对话记成超时，只能取走一次", () => {
    const onEnd = vi.fn();
    watchScheduledRun(THREAD, makeRun(), RUNTIME, onEnd);
    vi.advanceTimersByTime(SCHEDULE_RUN_TIMEOUT_MS);
    expect(onEnd).toHaveBeenCalledWith({
      outcome: RUN_OUTCOME.FAILED,
      errorCode: SCHEDULE_ERROR_CODE.RUN_TIMEOUT,
    });
    expect(requestAbortStream).toHaveBeenCalledWith(STREAM, THREAD);
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBe(`${TITLE_FAILED}|${SCHEDULE_NAME}`);
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBeNull();
  });

  it("还没到运行上限：不记", () => {
    const onEnd = vi.fn();
    watchScheduledRun(THREAD, makeRun(), RUNTIME, onEnd);
    vi.advanceTimersByTime(SCHEDULE_RUN_TIMEOUT_MS - 1);
    expect(onEnd).not.toHaveBeenCalled();
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBeNull();
  });

  it("同一轮被用户在输入框停下（流先结束）：不记", () => {
    const onEnd = vi.fn();
    watchScheduledRun(THREAD, makeRun(), RUNTIME, onEnd);
    endStream();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBeNull();
  });

  it("同一轮被用户在定时行上停下：不记", () => {
    const onEnd = vi.fn();
    watchScheduledRun(THREAD, makeRun(), RUNTIME, onEnd);
    stopScheduledRun(THREAD);
    expect(chat.state.stopStreaming).toHaveBeenCalledWith(THREAD, "user_stop");
    endStream();
    expect(onEnd).toHaveBeenCalledWith({ outcome: RUN_OUTCOME.CANCELLED });
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBeNull();
  });
});

describe("定时轮超时的记号：只看登记和流的先后", () => {
  it("定时项没有名称：用通用叫法", () => {
    timeOutWhileStreaming({ title: "" });
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBe(`${TITLE_FAILED}|${NAME_UNTITLED}`);
  });

  it("登记撤掉时在跑的是别的流：不记", () => {
    timeOutWhileStreaming({ streamId: "s-other" });
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBeNull();
  });

  it("对话没等到检查就接着跑了别的流：记号作废；还是原来那条流就留着", () => {
    timeOutWhileStreaming();
    keepScheduledRunTimeout(THREAD, STREAM);
    keepScheduledRunTimeout("t-other", "s2");
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBe(`${TITLE_FAILED}|${SCHEDULE_NAME}`);

    timeOutWhileStreaming();
    keepScheduledRunTimeout(THREAD, "s2");
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBeNull();
  });

  it("停止留意之后不再记；清空后取不到", () => {
    timeOutWhileStreaming();
    resetScheduledRunTimeouts();
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBeNull();

    stopWatch();
    timeOutWhileStreaming();
    expect(takeScheduledRunTimeoutTitle(THREAD)).toBeNull();
  });
});
