/**
 * Q486 回归：插话投出后，在桌面上尝试编辑 / 删除 / 清空都无效；`user_steer_applied` 到达时
 * 写出的插话段正文等于投递时的原文，队列里这一项被移除。
 */
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import type { ChatSegment } from "../../../entities/chat/types";
import { userSteerIdOf } from "../../../entities/chat/userSteer";
import type { ChatState } from "../../../stores/chatState";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { createSegment } from "../../../stores/renderTurns";
import type { StreamContext } from "../../../stores/streamHandlers/streamSegments";
import { handleUserSteerApplied } from "../../../stores/streamHandlers/streamUserSteer";
import { QueuedMessages } from "./QueuedMessages";
import { useQueuedMessages } from "./useQueuedMessages";

const invokeState = vi.hoisted(() => ({ invokeCmd: vi.fn() }));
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
vi.mock("./QueuedEditor", () => ({
  QueuedEditor: () => <div data-testid="queued-editor" />,
}));

const THREAD = "thread-1";
const ROOT = "turn-assistant-1";
const STEER_TEXT = "顺便把端口改成 8080";

/** 与 `streamUserSteer.test` 同款：流处理只读写这一份局部 ChatState。 */
function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [THREAD]: initial },
    streamingByThread: { [THREAD]: { turnId: ROOT, streamId: "s" } },
    activeThreadId: THREAD,
  } as unknown as ChatState;
  const ctx = {
    threadId: THREAD,
    streamId: "s",
    assistantTurnId: ROOT,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { state, ctx };
}

const queued = () => useQueuedMessageStore.getState().queueByThread[THREAD] ?? [];

beforeEach(() => {
  invokeState.invokeCmd.mockReset();
  localStorage.clear();
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  useChatStore.setState({
    errorNoticeByThread: {},
    streamingByThread: { [THREAD]: { turnId: ROOT, streamId: "s" } },
    modeTransitioningByThread: {},
    modeByThread: {},
    segmentsByThread: { [THREAD]: [] },
    stopStreaming: vi.fn(),
  } as never);
});

describe("插话中锁定 → user_steer_applied", () => {
  it("改 / 删 / 清空都无效，注入后写出的插话段等于投递原文并出队", async () => {
    invokeState.invokeCmd.mockResolvedValue({ accepted: true, outcome: "accepted" });
    useQueuedMessageStore.getState().enqueue(THREAD, { threadId: THREAD, content: STEER_TEXT });
    const id = queued()[0].id;
    const hook = renderHook(() =>
      useQueuedMessages({ threadId: THREAD, blocked: false, sendMessage: vi.fn() }),
    );

    act(() => hook.result.current.steerOrSend(id));
    await waitFor(() =>
      expect(useQueuedMessageStore.getState().steeringByThread[THREAD]?.[id]).toBe(true),
    );
    const delivered = invokeState.invokeCmd.mock.calls.find(
      ([cmd]) => cmd === CMD.AGENT_THREAD_STEER,
    )?.[1] as { text: string };
    expect(delivered.text).toBe(STEER_TEXT);

    render(<QueuedMessages threadId={THREAD} queue={hook.result.current} />);
    const [row] = screen.getAllByTestId("queued-row");
    expect(within(row).queryByRole("button", { name: "queue.edit" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "queue.remove" })).toBeNull();
    fireEvent.doubleClick(within(row).getByText(STEER_TEXT));
    act(() => useQueuedMessageStore.getState().beginEdit(THREAD, id));
    act(() => useQueuedMessageStore.getState().clear(THREAD));
    expect(useQueuedMessageStore.getState().editingByThread[THREAD]).toBeUndefined();
    expect(queued().map((item) => [item.id, item.options.content])).toEqual([[id, STEER_TEXT]]);

    const { state, ctx } = createCtx([
      createSegment(THREAD, "turn-user-1", 1, "user", "user", "改一下配置"),
    ]);
    act(() =>
      handleUserSteerApplied(
        {
          type: "user_steer_applied",
          steer_id: id,
          content: delivered.text,
          model_content: `<m>${delivered.text}</m>`,
          definition_state: null,
        },
        ctx,
      ),
    );

    const steer = state.segmentsByThread[THREAD].find((segment) => userSteerIdOf(segment) === id);
    expect(steer?.content).toBe(STEER_TEXT);
    expect(queued()).toEqual([]);
    expect(useQueuedMessageStore.getState().steeringByThread[THREAD]).toEqual({});
  });
});
