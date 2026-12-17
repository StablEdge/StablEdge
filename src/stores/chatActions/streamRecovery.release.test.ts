/**
 * 终止帧到了、收尾却没清掉 streaming（收尾步骤抛错被分发入口吞掉）时，监听与看门狗随即
 * 拆除，会话就再也没有出口。这里锁住兜底：处理完终止帧仍占着 streaming 就强制复位。
 * 另锁换号冻结期间不拆监听——同一账号恢复后还要靠它收尾。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccountScopeToken, resetAccountScopeForTest } from "../../platform/accountScope";
import { useChatStore } from "../chatStore";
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
      if (endThrows.value) throw new Error("收尾失败");
      return actual.handleStreamEnd(...args);
    },
  };
});

const THREAD_ID = "thread-r";
const STREAM_ID = "stream-r";

function seedStreaming() {
  useChatStore.setState({
    activeThreadId: THREAD_ID,
    segmentsByThread: { [THREAD_ID]: [] },
    streamingByThread: { [THREAD_ID]: { streamId: STREAM_ID, turnId: "turn-a" } },
    isStreaming: true,
  });
}

async function attach() {
  listeners.length = 0;
  await attachStreamListener(
    { thread_id: THREAD_ID, stream_id: STREAM_ID, assistant_turn_id: "turn-a" },
    useChatStore.setState,
    useChatStore.getState,
  );
  return listeners[0];
}

describe("终止帧后的 streaming 兜底复位", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    invokeCmdMock.mockResolvedValue(undefined);
    endThrows.value = true;
    seedStreaming();
  });

  it("收尾抛错时仍复位 streaming", async () => {
    const deliver = await attach();
    deliver({ payload: { type: "done", stream_id: STREAM_ID } });
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined();
    expect(useChatStore.getState().isStreaming).toBe(false);
  });

  it("正常收尾不受影响", async () => {
    endThrows.value = false;
    const deliver = await attach();
    deliver({ payload: { type: "done", stream_id: STREAM_ID } });
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined();
  });

  it("换号冻结期间帧被丢弃但监听保留，同一账号恢复后终止帧照常收尾", async () => {
    endThrows.value = false;
    const deliver = await attach();
    clearAccountScopeToken();
    deliver({ payload: { type: "done", stream_id: STREAM_ID } });
    expect(useChatStore.getState().streamingByThread[THREAD_ID]?.streamId).toBe(STREAM_ID);
    resetAccountScopeForTest();
    deliver({ payload: { type: "done", stream_id: STREAM_ID } });
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined();
  });

  it("别的流的终止帧不动本对话的 streaming", async () => {
    const deliver = await attach();
    deliver({ payload: { type: "done", stream_id: "stream-other" } });
    expect(useChatStore.getState().streamingByThread[THREAD_ID]?.streamId).toBe(STREAM_ID);
  });
});
