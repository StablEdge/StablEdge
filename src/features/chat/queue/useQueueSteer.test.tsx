/**
 * 排队消息 ↑ 的静默插话：投递 / 还原 / 空闲直发 / Shift 走停止并发送 / 断流竞态对账。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { userSteerIdOf } from "../../../entities/chat/userSteer";
import { useQueuedMessages } from "./useQueuedMessages";
import { reconcileSteers, settleUnconsumedSteers } from "./queueSteerSettle";

const invokeState = vi.hoisted(() => ({ invokeCmd: vi.fn() }));
// 部分替换：保留真实导出，其他模块在加载时用到的导出（如 onThreadSaveFailed）不会缺失。
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  ...invokeState,
}));
vi.mock("../../plugin-workspace/agentBindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plugin-workspace/agentBindings")>()),
  withPluginBindings: (options: unknown) => options,
}));
vi.mock("../../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));

const THREAD = "thread-1";
const invokeCmd = invokeState.invokeCmd;

function setStreaming(streaming: boolean) {
  act(() =>
    useChatStore.setState({
      streamingByThread: streaming ? { [THREAD]: { turnId: "t", streamId: "s" } } : {},
    } as never),
  );
}

function setup(streaming: boolean) {
  const sendMessage = vi.fn();
  const stopStreaming = vi.fn();
  useChatStore.setState({ stopStreaming } as never);
  setStreaming(streaming);
  const hook = renderHook(() =>
    useQueuedMessages({ threadId: THREAD, blocked: false, sendMessage }),
  );
  return { sendMessage, stopStreaming, hook };
}

function enqueue(content: string): string {
  useQueuedMessageStore.getState().enqueue(THREAD, { threadId: THREAD, content });
  const queue = useQueuedMessageStore.getState().queueByThread[THREAD];
  return queue[queue.length - 1].id;
}

function steering(id: string): boolean {
  return Boolean(useQueuedMessageStore.getState().steeringByThread[THREAD]?.[id]);
}

function queuedIds(): string[] {
  return (useQueuedMessageStore.getState().queueByThread[THREAD] ?? []).map((item) => item.id);
}

const deps = () => ({
  threadId: THREAD,
  get: useChatStore.getState,
  set: useChatStore.setState,
  scheduleSave: vi.fn(),
});

beforeEach(() => {
  invokeCmd.mockReset();
  localStorage.clear();
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  useChatStore.setState({
    errorNoticeByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
    modeByThread: {},
    segmentsByThread: { [THREAD]: [] },
  } as never);
});

describe("useQueueSteer via useQueuedMessages.steerOrSend", () => {
  it("steers while streaming: posts to the host and marks the item as steering", async () => {
    invokeCmd.mockResolvedValue({ accepted: true, outcome: "accepted" });
    const { hook, stopStreaming, sendMessage } = setup(true);
    const id = enqueue("顺便看看日志");

    act(() => hook.result.current.steerOrSend(id));

    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_THREAD_STEER, {
      threadId: THREAD,
      steerId: id,
      text: "顺便看看日志",
    });
    expect(stopStreaming).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledTimes(1));
    expect(steering(id)).toBe(true);
    expect(queuedIds()).toEqual([id]);
  });

  it("restores the item when sidecar rejects (stream already finished)", async () => {
    invokeCmd.mockResolvedValue({ accepted: false, outcome: "not_running" });
    const { hook } = setup(true);
    const id = enqueue("晚了一步");

    act(() => hook.result.current.steerOrSend(id));

    await waitFor(() => expect(steering(id)).toBe(false));
    expect(queuedIds()).toEqual([id]);
  });

  it("restores the item when the host call fails", async () => {
    invokeCmd.mockRejectedValue(new Error("sidecar down"));
    const { hook } = setup(true);
    const id = enqueue("投递失败");

    act(() => hook.result.current.steerOrSend(id));

    await waitFor(() => expect(steering(id)).toBe(false));
    expect(queuedIds()).toEqual([id]);
  });

  it("sends directly when idle", async () => {
    // 空闲出队前先问 Host 是否仍有活动流（撞流修复）；Host 不忙就直接发。
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.AGENT_ACTIVE_STREAMS ? [] : undefined,
    );
    const { hook, sendMessage } = setup(false);
    const id = enqueue("现在就发");

    act(() => hook.result.current.steerOrSend(id));

    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ content: "现在就发" })),
    );
    // 空闲时不走插话：只允许查 Host 活动流，不得调用插话命令。
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.AGENT_THREAD_STEER, expect.anything());
    for (const [cmd] of invokeCmd.mock.calls) expect(cmd).toBe(CMD.AGENT_ACTIVE_STREAMS);
  });

  it("falls back to stop-and-send for messages with attachments", () => {
    const { hook, stopStreaming } = setup(true);
    useQueuedMessageStore.getState().enqueue(THREAD, {
      threadId: THREAD,
      content: "看图",
      imageAttachments: [{ id: "img" } as never],
    });
    const [item] = useQueuedMessageStore.getState().queueByThread[THREAD];

    act(() => hook.result.current.steerOrSend(item.id));

    expect(invokeCmd).not.toHaveBeenCalled();
    expect(stopStreaming).toHaveBeenCalledWith(THREAD, "user_insert");
  });

  it("forceSend (Shift+click) still stops the turn instead of steering", () => {
    const { hook, stopStreaming } = setup(true);
    const id = enqueue("停下来先做这个");

    act(() => hook.result.current.forceSend(id));

    expect(invokeCmd).not.toHaveBeenCalled();
    expect(stopStreaming).toHaveBeenCalledWith(THREAD, "user_insert");
  });

  it("writes the steer segment instead of resending when sidecar says it was already applied", async () => {
    const { hook } = setup(true);
    const id = enqueue("重复点击");
    invokeCmd.mockResolvedValue({
      accepted: false,
      outcome: "already_applied",
      already_applied: true,
      steer_id: id,
      content: "重复点击",
      model_content: "<m>重复点击</m>",
      definition_state: null,
    });

    act(() => hook.result.current.steerOrSend(id));

    await waitFor(() => expect(queuedIds()).toEqual([]));
    const segs = useChatStore.getState().segmentsByThread[THREAD];
    expect(segs.filter((segment) => userSteerIdOf(segment) === id)).toHaveLength(1);
  });

  it("never steers subagent or office threads", async () => {
    const { canSteerThread } = await import("./useQueueSteer");
    useChatStore.setState({
      streamingByThread: {
        "subagent-w1": { turnId: "t", streamId: "s" },
        "office-1": { turnId: "t", streamId: "s" },
        [THREAD]: { turnId: "t", streamId: "s" },
      },
      modeByThread: { [THREAD]: "task" },
    } as never);

    expect(canSteerThread("subagent-w1")).toBe(false);
    expect(canSteerThread("office-1")).toBe(false);
    expect(canSteerThread(THREAD)).toBe(false);
  });

  it("keeps steering items out of the end-of-turn auto send", () => {
    const first = enqueue("插话中");
    const second = enqueue("普通排队");
    useQueuedMessageStore.getState().setSteering(THREAD, first, true);

    expect(useQueuedMessageStore.getState().take(THREAD)?.id).toBe(second);
  });
});

describe("queueSteerSettle (stream end / disconnect race)", () => {
  it("restores ids listed in done.unconsumed_steer_ids synchronously, without probing", () => {
    const id = enqueue("没被看到");
    useQueuedMessageStore.getState().setSteering(THREAD, id, true);

    settleUnconsumedSteers(deps(), { type: "done", unconsumed_steer_ids: [id] });

    expect(steering(id)).toBe(false);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("probes before restoring on cancel / error and backfills when sidecar already applied it", async () => {
    const id = enqueue("断流前已注入");
    useQueuedMessageStore.getState().setSteering(THREAD, id, true);
    invokeCmd.mockResolvedValue({
      accepted: false,
      outcome: "already_applied",
      already_applied: true,
      steer_id: id,
      content: "断流前已注入",
      model_content: "<m/>",
      definition_state: { v: 1, keys: {} },
    });

    await reconcileSteers(deps());

    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_THREAD_STEER, {
      threadId: THREAD,
      steerId: id,
      text: "",
      probe: true,
    });
    expect(queuedIds()).toEqual([]);
    const segs = useChatStore.getState().segmentsByThread[THREAD];
    expect(segs.filter((segment) => userSteerIdOf(segment) === id)).toHaveLength(1);
  });

  it("restores as a normal queued message when the probe finds nothing", async () => {
    const id = enqueue("没注入");
    useQueuedMessageStore.getState().setSteering(THREAD, id, true);
    invokeCmd.mockResolvedValue({ accepted: false, outcome: "unknown" });

    await reconcileSteers(deps());

    expect(steering(id)).toBe(false);
    expect(queuedIds()).toEqual([id]);
    expect(useChatStore.getState().segmentsByThread[THREAD]).toEqual([]);
  });

  it("restores the steering item after the user stops the turn (stream → idle)", async () => {
    invokeCmd.mockResolvedValueOnce({ accepted: true, outcome: "accepted" });
    const { hook } = setup(true);
    const id = enqueue("停了再说");
    act(() => hook.result.current.steerOrSend(id));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledTimes(1));

    invokeCmd.mockResolvedValueOnce({ accepted: false, outcome: "unknown" });
    setStreaming(false);

    await waitFor(() => expect(steering(id)).toBe(false));
    expect(invokeCmd).toHaveBeenLastCalledWith(
      CMD.AGENT_THREAD_STEER,
      expect.objectContaining({ steerId: id, probe: true }),
    );
  });
});
