/**
 * 前端强制复位 streaming 时通知宿主中止（Q-286-3 方案 A）：真实终止帧触发，看门狗 /
 * 取消未命中（宿主已无此流）不触发；通知失败不外抛。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useChatStore } from "../chatStore";
import { reportForcedRelease } from "./streamForcedRelease";
import { attachStreamListener } from "./streamRecovery";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const listeners = vi.hoisted(() => [] as Array<(event: { payload: unknown }) => void>);
const endThrows = vi.hoisted(() => ({ value: true }));

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn((_event: string, cb: (event: { payload: unknown }) => void) => {
    listeners.push(cb);
    return Promise.resolve(() => undefined);
  }),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../streamHandlers/streamEnd", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../streamHandlers/streamEnd")>();
  return {
    ...actual,
    handleStreamEnd: (...args: Parameters<typeof actual.handleStreamEnd>) => {
      if (endThrows.value) throw new Error("end failed");
      return actual.handleStreamEnd(...args);
    },
  };
});

const THREAD_ID = "thread-forced";
const STREAM_ID = "stream-forced";

function abortCalls() {
  return invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.AGENT_ABORT_STREAM);
}

async function attach() {
  listeners.length = 0;
  useChatStore.setState({
    activeThreadId: THREAD_ID,
    segmentsByThread: { [THREAD_ID]: [] },
    streamingByThread: { [THREAD_ID]: { streamId: STREAM_ID, turnId: "turn-f" } },
    isStreaming: true,
  });
  await attachStreamListener(
    { thread_id: THREAD_ID, stream_id: STREAM_ID, assistant_turn_id: "turn-f" },
    useChatStore.setState,
    useChatStore.getState,
  );
  return listeners[0];
}

describe("强制复位后通知宿主中止", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    invokeCmdMock.mockResolvedValue(undefined);
    endThrows.value = true;
  });

  it("终止帧后收尾失败被强制复位时，对本流发一次中止", async () => {
    const deliver = await attach();
    deliver({ payload: { type: "done", stream_id: STREAM_ID } });
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined();
    expect(abortCalls()).toEqual([[CMD.AGENT_ABORT_STREAM, { streamId: STREAM_ID }]]);
  });

  it("正常收尾不发中止", async () => {
    endThrows.value = false;
    const deliver = await attach();
    deliver({ payload: { type: "done", stream_id: STREAM_ID } });
    expect(abortCalls()).toEqual([]);
  });

  it("宿主已无此流的本地收尾来源不发中止", () => {
    reportForcedRelease(THREAD_ID, STREAM_ID, "watchdog");
    reportForcedRelease(THREAD_ID, STREAM_ID, "abort_missed");
    expect(abortCalls()).toEqual([]);
  });

  it("通知失败只记日志不外抛", async () => {
    invokeCmdMock.mockRejectedValue(new Error("host down"));
    expect(() => reportForcedRelease(THREAD_ID, STREAM_ID, "error")).not.toThrow();
    await Promise.resolve();
    expect(abortCalls()).toHaveLength(1);
  });
});
