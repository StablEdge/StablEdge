/**
 * `stopStreaming` 取消链路回归（Stop 按钮失效修复）。
 *
 * 背景:`ChatInputActionBar` 曾把 `onStop` 直接绑到 `onClick`,React 把
 * SyntheticMouseEvent 注入 `stopStreaming(threadId?)` 的第一个参数;事件对象
 * truthy 绕过 `??` 回退,`streamingByThread[事件对象]` 查不到 runtime,
 * `agent_abort_stream` 从未发出——表现为点击 Stop 无效。
 *
 * 本测试锁两条防线:
 * 1. 正常字符串 / 缺省参数 → 按 activeThreadId 发出精确取消;
 * 2. 误传非 string(事件对象)→ 防御性回落 activeThreadId,取消仍发出。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installAccountScopeToken,
  requireAccountScopeToken,
  resetAccountScopeForTest,
} from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { useChatStore } from "../chatStore";
import { recoverHostActiveStreams } from "./sendActions";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const listenHostEventMock = vi.hoisted(() => vi.fn(() => Promise.resolve(() => undefined)));
const ensureFreshTokenMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

vi.mock("../../platform/listen", () => ({
  listenHostEvent: listenHostEventMock,
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock("../../api/client", () => ({
  apiClient: {
    ensureFreshToken: ensureFreshTokenMock,
  },
}));

const THREAD_ID = "thread-1";
const STREAM_ID = "stream-abc";

function abortCalls() {
  return invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.AGENT_ABORT_STREAM);
}

describe("stopStreaming 取消链路", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    invokeCmdMock.mockResolvedValue({
      found: true,
      accepted: true,
      final_state: "cancelled",
    });
    listenHostEventMock.mockResolvedValue(vi.fn());
    ensureFreshTokenMock.mockResolvedValue(undefined);

    useChatStore.setState({
      threads: [{ id: THREAD_ID, title: "Thread 1", createdAt: 1, updatedAt: 1 }],
      activeThreadId: THREAD_ID,
      segmentsByThread: { [THREAD_ID]: [] },
      streamingByThread: {
        [THREAD_ID]: { streamId: STREAM_ID, turnId: "turn-assistant-1" },
      },
      isStreaming: true,
      _loaded: true,
    });
  });

  afterEach(() => {
    resetAccountScopeForTest();
    vi.useRealTimers();
  });

  it("缺省参数时按 activeThreadId 发出精确取消", () => {
    useChatStore.getState().stopStreaming();

    expect(abortCalls()).toHaveLength(1);
    expect(abortCalls()[0][1]).toEqual({ streamId: STREAM_ID });
  });

  it("显式传 threadId 时按该 thread 的 streamId 取消", () => {
    useChatStore.getState().stopStreaming(THREAD_ID);

    expect(abortCalls()).toHaveLength(1);
    expect(abortCalls()[0][1]).toEqual({ streamId: STREAM_ID });
  });

  it("误把事件对象当 threadId 传入时,回落 activeThreadId 仍发出取消(回归)", () => {
    const fakeMouseEvent = { type: "click", target: {} };
    (useChatStore.getState().stopStreaming as (arg?: unknown) => void)(fakeMouseEvent);

    expect(abortCalls()).toHaveLength(1);
    expect(abortCalls()[0][1]).toEqual({ streamId: STREAM_ID });
  });

  it("无在途流时不发起取消(不触发全量取消)", () => {
    useChatStore.setState({ streamingByThread: {} });

    useChatStore.getState().stopStreaming();

    expect(abortCalls()).toHaveLength(0);
  });

  it("同一 thread 已在流式时 action 层拒绝重复发送", () => {
    useChatStore.getState().sendMessage({
      threadId: THREAD_ID,
      content: "不应发送",
    });

    expect(invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE)).toHaveLength(
      0,
    );
    expect(listenHostEventMock).not.toHaveBeenCalled();
  });

  function hostReplies(abort: Record<string, unknown>, active: unknown[]) {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ABORT_STREAM) return abort;
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) return active;
      return undefined;
    });
  }

  const activeCalls = () =>
    invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.AGENT_ACTIVE_STREAMS);

  it("abort 未命中且宿主已无此流时立即本地收尾，不等看门狗", async () => {
    hostReplies({ found: false, accepted: true, final_state: "cancel_pending_registration" }, []);

    useChatStore.getState().stopStreaming(THREAD_ID);

    await vi.waitFor(() =>
      expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined(),
    );
    expect(useChatStore.getState().isStreaming).toBe(false);
    expect(activeCalls()).toHaveLength(1);
  });

  it("旧宿主不带 found 时按 final_state 判未命中，同样收尾", async () => {
    hostReplies({ accepted: true, final_state: "cancel_pending_registration" }, []);

    useChatStore.getState().stopStreaming(THREAD_ID);

    await vi.waitFor(() =>
      expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined(),
    );
  });

  it("abort 未命中但宿主仍登记该流时继续等 done", async () => {
    hostReplies({ found: false, accepted: true, final_state: "cancel_pending_registration" }, [
      { thread_id: THREAD_ID, stream_id: STREAM_ID, assistant_turn_id: "turn-assistant-1" },
    ]);

    useChatStore.getState().stopStreaming(THREAD_ID);

    await vi.waitFor(() => expect(activeCalls()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useChatStore.getState().streamingByThread[THREAD_ID]?.streamId).toBe(STREAM_ID);
  });

  it("abort 命中时不对账、不抢先收尾，等终止帧", async () => {
    hostReplies({ found: true, accepted: true, final_state: "cancelled" }, []);

    useChatStore.getState().stopStreaming(THREAD_ID);

    await vi.waitFor(() => expect(abortCalls()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(activeCalls()).toHaveLength(0);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]?.streamId).toBe(STREAM_ID);
  });

  it("宿主确认已停，但终止帧丢失：短暂等待后对账收尾，不等静默看门狗", async () => {
    hostReplies({ found: true, accepted: true, final_state: "cancelled" }, []);
    useChatStore.getState().stopStreaming(THREAD_ID);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(activeCalls()).toHaveLength(1);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined();
    expect(useChatStore.getState().isStreaming).toBe(false);
  });

  it("只收到取消请求受理，即使活跃表为空也不伪造完成", async () => {
    hostReplies({ found: true, accepted: true, final_state: "cancellation_requested" }, []);
    useChatStore.getState().stopStreaming(THREAD_ID);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(activeCalls()).toHaveLength(0);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]?.streamId).toBe(STREAM_ID);
  });

  it("宿主确认已停但仍占槽，不伪造停止完成", async () => {
    hostReplies({ found: true, accepted: true, final_state: "cancelled" }, [
      { thread_id: THREAD_ID, stream_id: STREAM_ID, status: "cancelling" },
    ]);
    useChatStore.getState().stopStreaming(THREAD_ID);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]?.streamId).toBe(STREAM_ID);
  });

  it("停止回执迟到时不对已收尾的流补帧，也不清掉同对话的新一轮", async () => {
    hostReplies({ found: true, accepted: true, final_state: "cancelled" }, []);
    useChatStore.getState().stopStreaming(THREAD_ID);
    await vi.advanceTimersByTimeAsync(0);
    const next = { streamId: "stream-new", turnId: "turn-new" };
    useChatStore.setState({ streamingByThread: { [THREAD_ID]: next } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(activeCalls()).toHaveLength(0);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toEqual(next);
  });

  it("对账期间已换号，即使流号和 generation 相同也不收尾", async () => {
    const scope = requireAccountScopeToken();
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ABORT_STREAM) {
        return { found: true, accepted: true, final_state: "cancelled" };
      }
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        installAccountScopeToken({ ...scope, principalKey: "other-user" });
        return [];
      }
      return undefined;
    });
    useChatStore.getState().stopStreaming(THREAD_ID);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(activeCalls()).toHaveLength(1);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]?.streamId).toBe(STREAM_ID);
  });

  it("初始化时从 Host 查询恢复最小 streaming 状态", async () => {
    useChatStore.setState({ streamingByThread: {}, isStreaming: false });
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        return [
          {
            thread_id: THREAD_ID,
            stream_id: STREAM_ID,
            assistant_turn_id: "turn-assistant-restored",
            status: "streaming",
          },
        ];
      }
      if (cmd === CMD.THREAD_MESSAGES_LOAD_CHUNK) {
        return { segmentsJson: "[]", totalCount: 0, nextOrd: null, revision: 0 };
      }
      return undefined;
    });

    await recoverHostActiveStreams(useChatStore.setState, useChatStore.getState);

    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toEqual({
      streamId: STREAM_ID,
      turnId: "turn-assistant-restored",
    });
    expect(listenHostEventMock).toHaveBeenCalledTimes(1);
  });
});
