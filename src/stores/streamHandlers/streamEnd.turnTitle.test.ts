/**
 * 收尾时通知标题的接线：「已回复 / 等你确认 / 任务完成」。
 *
 * 清单状态取自本轮的 `todo_list` 段（`todo_update` 写入的那份）。本文件不初始化 i18n，
 * 标题按 `turnSummaryText.ts` 的英文兜底断言。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment, TodoItem } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEnd } from "./streamEnd";
import { notifyPlanConfirmation } from "./streamNotifications";
import type { StreamContext } from "./streamSegments";
import { resetTurnCompletionForTests } from "../../features/background-subagents/turnCompletionNotice";
import {
  lastTurnAborted,
  resetAbortedTurns,
} from "../../features/desktop-notification/abortedTurns";
import {
  COMPLETION_ARTIFACT_WINDOW_MS,
  resetTurnSummaryNotifications,
} from "../../features/desktop-notification/turnSummaryNotifications";

const notification = vi.hoisted(() => ({ sendBackgroundNotification: vi.fn() }));

vi.mock("../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/notification")>()),
  sendBackgroundNotification: notification.sendBackgroundNotification,
}));
vi.mock("../../features/enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

const TID = "thread-title";
const TURN = "turn-title-2";
const PREVIOUS_TURN = "turn-title-1";
const STREAM = "stream-title-1";

const TITLE_REPLIED = "Replied";
const TITLE_COMPLETED = "Task completed";
const TITLE_PENDING = "Waiting for your confirmation";

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: initial },
    statusTextByThread: {},
    streamingByThread: { [TID]: { streamId: STREAM, turnId: TURN } },
    completedUnreadThreadIds: [],
    activeThreadId: TID,
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    streamId: STREAM,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return ctx;
}

function reply(turnId: string, seqNo: number): ChatSegment {
  return createSegment(TID, turnId, seqNo, "assistant", "assistant_final", "写完了");
}

function todoList(turnId: string, seqNo: number, statuses: TodoItem["status"][]): ChatSegment {
  const todos: TodoItem[] = statuses.map((status, index) => ({
    id: `todo-${index}`,
    content: `步骤 ${index}`,
    activeForm: `正在处理步骤 ${index}`,
    status,
  }));
  return createSegment(TID, turnId, seqNo, "assistant", "todo_list", "", { metadata: { todos } });
}

function sent() {
  return notification.sendBackgroundNotification.mock.calls;
}

/** 正常结束一轮并等晚到产物窗口过去，返回发出的那条通知的标题。 */
function titleAfterDone(segments: ChatSegment[]): unknown {
  handleStreamEnd({ type: "done" }, createCtx(segments));
  vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
  expect(sent()).toHaveLength(1);
  return sent()[0][0];
}

describe("handleStreamEnd 通知标题", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    resetTurnCompletionForTests();
    resetTurnSummaryNotifications();
    resetAbortedTurns();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("本轮没有待办清单：已回复", () => {
    expect(titleAfterDone([reply(TURN, 1)])).toBe(TITLE_REPLIED);
  });

  it("本轮清单全部完成：任务完成", () => {
    const segments = [todoList(TURN, 1, ["completed", "completed"]), reply(TURN, 2)];
    expect(titleAfterDone(segments)).toBe(TITLE_COMPLETED);
  });

  it("本轮清单还有没做完的项：已回复", () => {
    const segments = [todoList(TURN, 1, ["completed", "in_progress", "pending"]), reply(TURN, 2)];
    expect(titleAfterDone(segments)).toBe(TITLE_REPLIED);
  });

  it("之前轮次的清单全部完成、本轮没写清单：已回复", () => {
    const segments = [
      todoList(PREVIOUS_TURN, 1, ["completed"]),
      reply(PREVIOUS_TURN, 2),
      reply(TURN, 3),
    ];
    expect(titleAfterDone(segments)).toBe(TITLE_REPLIED);
  });

  it("有待确认事项：等你确认，清单全部完成也一样", () => {
    notifyPlanConfirmation(TID, "title-turn-a", "plan-title");
    const segments = [todoList(TURN, 1, ["completed"]), reply(TURN, 2)];
    expect(titleAfterDone(segments)).toBe(TITLE_PENDING);
  });

  it("出错或用户中止：清单全部完成也不发完成通知", () => {
    const segments = [todoList(TURN, 1, ["completed"]), reply(TURN, 2)];

    handleStreamEnd(
      { type: "error", code: "UPSTREAM_DISCONNECT", message: "x" },
      createCtx(segments),
    );
    handleStreamEnd({ type: "done", reason: "aborted" }, createCtx(segments));
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);

    expect(sent()).toHaveLength(0);
  });

  it("记下这一轮是否被中止：只有 aborted 收尾算，之后正常或出错收尾都改写回来", () => {
    const segments = [reply(TURN, 1)];

    handleStreamEnd({ type: "done", reason: "aborted" }, createCtx(segments));
    expect(lastTurnAborted(TID)).toBe(true);

    handleStreamEnd({ type: "done" }, createCtx(segments));
    expect(lastTurnAborted(TID)).toBe(false);

    handleStreamEnd({ type: "done", reason: "aborted" }, createCtx(segments));
    handleStreamEnd(
      { type: "error", code: "UPSTREAM_DISCONNECT", message: "x" },
      createCtx(segments),
    );
    expect(lastTurnAborted(TID)).toBe(false);
  });

  it("旧流晚到的中止帧不改写记录", () => {
    const ctx = createCtx([reply(TURN, 1)]);
    ctx.get().streamingByThread[TID] = { streamId: "stream-newer", turnId: TURN };

    handleStreamEnd({ type: "done", reason: "aborted" }, ctx);

    expect(lastTurnAborted(TID)).toBe(false);
  });
});
