import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEND_REJECT_REASON, type SendMessageOptions } from "../../../entities/chat/segmentTypes";
import {
  createDabErrorDetail,
  DAB_ERROR_CODE,
  decideDabError,
  LOCAL_ERROR_CODE,
} from "../../../entities/errors";
import { CMD } from "../../../platform/commands";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { useQueuedMessages } from "./useQueuedMessages";
import { PERSIST_KEY } from "../../../platform/storage";
import {
  QUEUE_STREAM_ACTIVE_MAX_ATTEMPTS,
  QUEUE_STREAM_ACTIVE_RETRY_MS,
  resetQueueDispatchForTests,
} from "./queueDispatch";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../plugin-workspace/agentBindings", () => ({
  withPluginBindings: (options: unknown) => options,
}));

/** Host 活动流表里是否还挂着本对话（前端已空闲、Host 仍在收尾的窗口）。 */
let hostBusy = false;

/** 出队要先异步问一次 Host；把这一步跑完（远小于重试间隔，不会触发退避定时器）。 */
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const settle = () => wait(1);

const THREAD = "thread-1";

function persistRestoredQueue() {
  localStorage.setItem(
    PERSIST_KEY.QUEUED_MESSAGES_V1,
    JSON.stringify({
      state: {
        queueByThread: {
          [THREAD]: [{ id: "restored", options: { content: "wait for me" } }],
        },
      },
      version: 1,
    }),
  );
}

function setStreaming(streaming: boolean) {
  act(() =>
    useChatStore.setState({
      streamingByThread: streaming ? { [THREAD]: { turnId: "t", streamId: "s" } } : {},
    } as never),
  );
}

function setErrorNotice(code: string) {
  const detail = createDabErrorDetail(code, "boom", { retryable: false });
  act(() =>
    useChatStore.setState({
      errorNoticeByThread: {
        [THREAD]: { detail, decision: decideDabError(detail), streamId: "s", createdAt: 1 },
      },
    }),
  );
}

/** 队列只看 store 里本对话的流式状态；这里的 rerender({ streaming }) 就是改 store。 */
function setup(initialStreaming: boolean) {
  const sendMessage = vi.fn();
  setStreaming(initialStreaming);
  const hook = renderHook(() =>
    useQueuedMessages({ threadId: THREAD, blocked: false, sendMessage }),
  );
  return {
    sendMessage,
    hook: {
      result: hook.result,
      rerender: ({ streaming }: { streaming: boolean }) => setStreaming(streaming),
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  hostBusy = false;
  invokeCmd.mockReset();
  invokeCmd.mockImplementation(async (cmd: string) =>
    cmd === CMD.AGENT_ACTIVE_STREAMS && hostBusy
      ? [{ thread_id: THREAD, stream_id: "old", assistant_turn_id: "old", status: "streaming" }]
      : [],
  );
  resetQueueDispatchForTests();
  localStorage.clear();
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  useChatStore.setState({
    errorNoticeByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
  });
});

afterEach(() => vi.useRealTimers());

describe("useQueuedMessages", () => {
  it("sends queued messages one per finished turn, in order", async () => {
    const { sendMessage, hook } = setup(true);
    act(() => {
      hook.result.current.enqueue({ threadId: THREAD, content: "first" });
      hook.result.current.enqueue({ threadId: THREAD, content: "second" });
    });

    hook.rerender({ streaming: false });
    await settle();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0].content).toBe("first");

    hook.rerender({ streaming: true });
    hook.rerender({ streaming: false });
    await settle();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1][0].content).toBe("second");
    expect(useQueuedMessageStore.getState().queueByThread[THREAD]).toEqual([]);
  });

  it("holds the queue after the user stops the turn", async () => {
    const { sendMessage, hook } = setup(true);
    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "later" }));
    act(() => useQueuedMessageStore.getState().setPaused(THREAD, true));

    hook.rerender({ streaming: false });
    await settle();
    expect(sendMessage).not.toHaveBeenCalled();

    const [item] = useQueuedMessageStore.getState().queueByThread[THREAD];
    act(() => hook.result.current.sendNow(item.id));
    await settle();
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ content: "later" }));
  });

  it.each([
    ["auth", DAB_ERROR_CODE.DESKTOP_SESSION_REVOKED],
    ["quota", DAB_ERROR_CODE.QUOTA_EXHAUSTED],
    ["mode switch", LOCAL_ERROR_CODE.MODE_SWITCH_FAILED],
    ["unknown", "SOMETHING_NEW"],
    ["empty", ""],
  ])("holds the queue when the turn ends with a %s error", (_label, code) => {
    const { sendMessage, hook } = setup(true);
    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "later" }));
    setErrorNotice(code);

    hook.rerender({ streaming: false });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
  });

  it.each([
    LOCAL_ERROR_CODE.THREAD_SAVE_FAILED,
    LOCAL_ERROR_CODE.THREAD_HYDRATION_FAILED,
    LOCAL_ERROR_CODE.THREAD_FORK_FAILED,
    DAB_ERROR_CODE.DESKTOP_TOKEN_EXPIRED,
    DAB_ERROR_CODE.PROVIDER_UPSTREAM_DISCONNECTED,
  ])("keeps sending after a self-healing %s error", async (code) => {
    const { sendMessage, hook } = setup(true);
    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "next" }));
    setErrorNotice(code);

    hook.rerender({ streaming: false });
    await settle();
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ content: "next" }));
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBeFalsy();
  });

  it("force-send stops the running turn and sends the chosen item once it has ended", async () => {
    const stopStreaming = vi.fn(() => useQueuedMessageStore.getState().setPaused(THREAD, true));
    useChatStore.setState({ stopStreaming });
    const { sendMessage, hook } = setup(true);
    act(() => {
      hook.result.current.enqueue({ threadId: THREAD, content: "first" });
      hook.result.current.enqueue({ threadId: THREAD, content: "urgent" });
    });
    expect(hook.result.current.canForceSend).toBe(true);

    const urgent = useQueuedMessageStore.getState().queueByThread[THREAD][1];
    act(() => hook.result.current.forceSend(urgent.id));
    expect(stopStreaming).toHaveBeenCalledWith(THREAD, "user_insert");
    expect(sendMessage).not.toHaveBeenCalled();

    hook.rerender({ streaming: false });
    await settle();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0].content).toBe("urgent");
    expect(
      useQueuedMessageStore.getState().queueByThread[THREAD].map((m) => m.options.content),
    ).toEqual(["first"]);
  });

  it("keeps the message queued while the conversation is still switching modes", () => {
    const { sendMessage, hook } = setup(true);
    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "keep me" }));
    act(() => useChatStore.setState({ modeTransitioningByThread: { [THREAD]: true } } as never));
    hook.rerender({ streaming: false });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(
      useQueuedMessageStore.getState().queueByThread[THREAD].map((m) => m.options.content),
    ).toEqual(["keep me"]);
  });

  it("does not auto-send a restored queue when a recovered stream finishes", async () => {
    persistRestoredQueue();
    await useQueuedMessageStore.persist.rehydrate();
    const { sendMessage, hook } = setup(true);

    hook.rerender({ streaming: false });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
    expect(useQueuedMessageStore.getState().queueByThread[THREAD]).toHaveLength(1);
  });

  it("keeps a restored queue paused across an unrelated new turn", async () => {
    persistRestoredQueue();
    await useQueuedMessageStore.persist.rehydrate();
    const { sendMessage, hook } = setup(false);

    hook.rerender({ streaming: true });
    hook.rerender({ streaming: false });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
    expect(useQueuedMessageStore.getState().restoredByThread[THREAD]).toBe(true);
    expect(useQueuedMessageStore.getState().queueByThread[THREAD]).toHaveLength(1);
  });

  it("does not send anything for a thread that was idle when mounted", () => {
    useQueuedMessageStore.getState().enqueue(THREAD, { threadId: THREAD, content: "stale" });
    const { sendMessage, hook } = setup(false);
    hook.rerender({ streaming: false });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  const queued = () =>
    (useQueuedMessageStore.getState().queueByThread[THREAD] ?? []).map((m) => m.options.content);

  it("waits while the Host still holds the previous stream although the UI is idle", async () => {
    hostBusy = true;
    const { sendMessage, hook } = setup(true);
    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "next" }));

    hook.rerender({ streaming: false });
    await wait(QUEUE_STREAM_ACTIVE_RETRY_MS * 2);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(queued()).toEqual(["next"]);

    hostBusy = false;
    await wait(QUEUE_STREAM_ACTIVE_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(queued()).toEqual([]);
  });

  it("puts a send refused for an active stream back and resends it exactly once", async () => {
    const { sendMessage, hook } = setup(true);
    sendMessage.mockImplementationOnce((options: SendMessageOptions) =>
      options.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE),
    );
    act(() => {
      hook.result.current.enqueue({ threadId: THREAD, content: "first" });
      hook.result.current.enqueue({ threadId: THREAD, content: "second" });
    });

    hook.rerender({ streaming: false });
    await settle();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(queued()).toEqual(["first", "second"]);

    await wait(QUEUE_STREAM_ACTIVE_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1][0].content).toBe("first");
    expect(queued()).toEqual(["second"]);

    await wait(QUEUE_STREAM_ACTIVE_RETRY_MS * 3);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it("pauses instead of dropping when the Host never frees the stream", async () => {
    hostBusy = true;
    const { sendMessage, hook } = setup(true);
    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "keep" }));

    hook.rerender({ streaming: false });
    await wait(QUEUE_STREAM_ACTIVE_RETRY_MS * (QUEUE_STREAM_ACTIVE_MAX_ATTEMPTS + 1));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(queued()).toEqual(["keep"]);
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
  });

  it("restores and pauses on any other rejection", async () => {
    const { sendMessage, hook } = setup(true);
    sendMessage.mockImplementationOnce((options: SendMessageOptions) => options.onRejected?.());
    act(() => hook.result.current.enqueue({ threadId: THREAD, content: "keep" }));

    hook.rerender({ streaming: false });
    await wait(QUEUE_STREAM_ACTIVE_RETRY_MS * 2);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(queued()).toEqual(["keep"]);
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
  });
});

describe("queuedMessageStore", () => {
  it("updates and removes a queued message", () => {
    const store = useQueuedMessageStore.getState();
    store.enqueue(THREAD, { threadId: THREAD, content: "hello" });
    const [item] = useQueuedMessageStore.getState().queueByThread[THREAD];
    store.updateContent(THREAD, item.id, "edited");
    expect(useQueuedMessageStore.getState().queueByThread[THREAD][0].options.content).toBe(
      "edited",
    );
    store.remove(THREAD, item.id);
    expect(useQueuedMessageStore.getState().queueByThread[THREAD]).toEqual([]);
  });
});
