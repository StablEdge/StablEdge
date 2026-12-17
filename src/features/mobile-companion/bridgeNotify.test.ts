import { beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.hoisted(() => ({ state: {} as Record<string, any> }));
const needs = vi.hoisted(() => ({
  byThread: {} as Record<string, Array<{ id: string; kind: string }>>,
}));
const segments = vi.hoisted(() => ({ byThread: {} as Record<string, unknown[]> }));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state, subscribe: () => () => undefined },
}));
vi.mock("../../api/mobile", () => ({
  getMobilePushKeyStatus: vi.fn(),
  notifyMobile: vi.fn(),
}));
vi.mock("../../i18n/t", () => ({
  tKb: (key: string) => key.split(".").pop(),
  // 定时轮的标题文案返回「key|名称」。
  tNs: (_ns: string, key: string, options?: { name?: string }) =>
    options?.name === undefined ? key : `${key}|${options.name}`,
}));
// 标题文案直接返回 key：这里只验选了哪一种标题，文字由桌面通知的测试验。
vi.mock("../desktop-notification/turnSummaryText", () => ({
  turnSummaryText: (key: string) => key,
}));
vi.mock("./bridgeView", () => ({
  segmentsOf: (threadId: string) => segments.byThread[threadId] ?? [],
}));
vi.mock("./snapshot", () => ({
  NEED_DECISION: "d:",
  needsOf: (thread: { id: string }) => needs.byThread[thread.id] ?? [],
}));
// 待确定表在这里恒为未读到：待确定项的推送在 bridgeNotify.decisions.test.ts 验。
vi.mock("../issues/questions/pendingQuestionsStore", () => ({
  usePendingQuestionsStore: { getState: () => ({ loaded: false, items: [] }) },
}));

import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../chat/system-turn/constants";
import { noteTurnEnded, resetAbortedTurns } from "../desktop-notification/abortedTurns";
import { scheduledDisplayContent } from "../thread-schedule/scheduledTurnText";
import { useThreadScheduleStore } from "../thread-schedule/threadScheduleStore";
import { collectNotices, resetNotifyForTest } from "./bridgeNotify";
import { resetScheduledRunTimeouts, watchScheduledRunTimeouts } from "./scheduledRunTimeout";

const TURN = "turn-assistant-1";
const STREAM = "stream-1";

function segment(seqNo: number, segType: string, metadata?: Record<string, unknown>) {
  return {
    id: `seg-${seqNo}`,
    threadId: "t1",
    turnId: TURN,
    seqNo,
    createdAt: 0,
    role: "assistant",
    segType,
    content: "",
    metadata,
  };
}

function todoList(seqNo: number, statuses: string[]) {
  return segment(seqNo, "todo_list", {
    todos: statuses.map((status, index) => ({ id: `todo-${index}`, status })),
  });
}

/** 定时到点发起的一轮：带定时来源标记的用户段 + 这一轮的回复。 */
function scheduledTurn() {
  const trigger = {
    ...segment(1, "user", { systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK }),
    turnId: "turn-user-1",
    role: "user",
    content: scheduledDisplayContent("每日巡检", "检查一遍服务状态", false),
  };
  return [trigger, todoList(2, ["completed"]), segment(3, "assistant_final")];
}

/** t1 上跑着一轮定时轮：流在跑、看守已登记，并建好基线。 */
function startScheduledRun() {
  segments.byThread.t1 = scheduledTurn();
  chat.state.streamingByThread = { t1: { streamId: STREAM, turnId: TURN } };
  useThreadScheduleStore.getState().setActiveRun("t1", {
    runId: "run-1",
    scheduleId: "schedule-1",
    title: "每日巡检",
    delayed: false,
    streamId: STREAM,
    startedAt: 0,
  });
  collectNotices();
}

/** t1 停下后发出的那条推送。 */
function noticeAfterStop(threadSegments: unknown[]) {
  collectNotices();
  segments.byThread.t1 = threadSegments;
  chat.state.streamingByThread = {};
  const notices = collectNotices();
  expect(notices).toHaveLength(1);
  return notices[0];
}

let stopTimeoutWatch: () => void = () => undefined;

beforeEach(() => {
  resetNotifyForTest();
  resetAbortedTurns();
  stopTimeoutWatch();
  useThreadScheduleStore.getState().reset();
  resetScheduledRunTimeouts();
  stopTimeoutWatch = watchScheduledRunTimeouts();
  needs.byThread = {};
  segments.byThread = {};
  chat.state = {
    threads: [
      { id: "t1", title: "部署" },
      { id: "t2", title: "" },
    ],
    streamingByThread: { t1: true },
    errorNoticeByThread: {},
  };
});

describe("collectNotices", () => {
  it("only sets a baseline on the first pass", () => {
    needs.byThread.t1 = [{ id: "a:1", kind: "approval" }];
    expect(collectNotices()).toEqual([]);
    expect(collectNotices()).toEqual([]);
  });

  it("reports new needs and runs that stopped", () => {
    collectNotices();
    needs.byThread.t2 = [{ id: "q:9", kind: "question" }];
    chat.state.streamingByThread = {};
    chat.state.errorNoticeByThread = { t1: "boom" };
    expect(collectNotices()).toEqual([
      { conversationId: "t1", title: "failed", body: "部署", kind: "failed", needId: null },
      {
        conversationId: "t2",
        title: "question",
        body: "untitled",
        kind: "question",
        needId: "q:9",
      },
    ]);
    expect(collectNotices()).toEqual([]);
  });

  it("says replied when a run ends cleanly without a todo list", () => {
    collectNotices();
    chat.state.streamingByThread = {};
    expect(collectNotices()).toEqual([
      {
        conversationId: "t1",
        title: "notify.turnReplied.title",
        body: "部署",
        kind: "done",
        needId: null,
      },
    ]);
  });

  it("says task completed only when the turn's todo list is all completed", () => {
    const done = noticeAfterStop([
      todoList(1, ["completed", "completed"]),
      segment(2, "assistant_final"),
    ]);
    expect(done).toMatchObject({ title: "notify.turnCompleted.title", kind: "done" });
  });

  it("says replied when the todo list still has unfinished items", () => {
    const unfinished = noticeAfterStop([
      todoList(1, ["completed", "in_progress"]),
      segment(2, "assistant_final"),
    ]);
    expect(unfinished).toMatchObject({ title: "notify.turnReplied.title", kind: "done" });
  });

  it("says waiting for confirmation when the turn's plan awaits confirmation", () => {
    const plan = { plan_id: "p1", title: "方案", status: "awaiting_confirmation" };
    const pending = noticeAfterStop([
      todoList(1, ["completed"]),
      segment(2, "plan", { plan }),
      segment(3, "assistant_final"),
    ]);
    expect(pending).toMatchObject({ title: "notify.turnSummary.titlePending", kind: "done" });
  });

  it("keeps the failed title when the run ends with an error", () => {
    collectNotices();
    segments.byThread.t1 = [todoList(1, ["completed"])];
    chat.state.streamingByThread = {};
    chat.state.errorNoticeByThread = { t1: "boom" };
    expect(collectNotices()).toMatchObject([{ title: "failed", kind: "failed" }]);
  });

  it("stays silent when the user stopped the run", () => {
    collectNotices();
    segments.byThread.t1 = [todoList(1, ["completed"]), segment(2, "assistant_final")];
    noteTurnEnded("t1", true);
    chat.state.streamingByThread = {};
    expect(collectNotices()).toEqual([]);
  });

  it("pushes again once a later run ends normally", () => {
    collectNotices();
    noteTurnEnded("t1", true);
    chat.state.streamingByThread = {};
    expect(collectNotices()).toEqual([]);

    chat.state.streamingByThread = { t1: true };
    collectNotices();
    noteTurnEnded("t1", false);
    chat.state.streamingByThread = {};
    expect(collectNotices()).toMatchObject([{ title: "notify.turnReplied.title", kind: "done" }]);
  });

  it("still reports a failure even if the previous run was stopped", () => {
    collectNotices();
    noteTurnEnded("t1", true);
    chat.state.streamingByThread = {};
    chat.state.errorNoticeByThread = { t1: "boom" };
    expect(collectNotices()).toMatchObject([{ title: "failed", kind: "failed" }]);
  });

  it("uses the schedule inbox wording when a scheduled turn ends normally", () => {
    const scheduled = noticeAfterStop(scheduledTurn());
    expect(scheduled).toMatchObject({
      title: "threadSchedule.notify.succeeded.title|每日巡检",
      body: "部署",
      kind: "done",
    });
  });

  it("keeps the failed title when a scheduled turn ends with an error", () => {
    collectNotices();
    segments.byThread.t1 = scheduledTurn();
    chat.state.streamingByThread = {};
    chat.state.errorNoticeByThread = { t1: "boom" };
    expect(collectNotices()).toMatchObject([{ title: "failed", kind: "failed" }]);
  });

  it("stays silent when a scheduled turn was stopped", () => {
    collectNotices();
    segments.byThread.t1 = scheduledTurn();
    noteTurnEnded("t1", true);
    chat.state.streamingByThread = {};
    expect(collectNotices()).toEqual([]);
  });

  it("pushes the schedule failed title when a scheduled turn hit the run limit", () => {
    startScheduledRun();
    // 超时：流还在跑，看守先撤了登记，随后这一轮以 aborted 收尾。
    useThreadScheduleStore.getState().setActiveRun("t1", null);
    noteTurnEnded("t1", true);
    chat.state.streamingByThread = {};
    expect(collectNotices()).toEqual([
      {
        conversationId: "t1",
        title: "threadSchedule.notify.failed.title|每日巡检",
        body: "部署",
        kind: "failed",
        needId: null,
      },
    ]);
    // 记号只用一次：同一个对话下一轮被用户停下，照旧不推。
    chat.state.streamingByThread = { t1: { streamId: "stream-2", turnId: TURN } };
    collectNotices();
    chat.state.streamingByThread = {};
    expect(collectNotices()).toEqual([]);
  });

  it("stays silent when the same scheduled turn was stopped by hand", () => {
    startScheduledRun();
    // 用户停止：流先结束，看守随后才撤登记。
    noteTurnEnded("t1", true);
    chat.state.streamingByThread = {};
    useThreadScheduleStore.getState().setActiveRun("t1", null);
    expect(collectNotices()).toEqual([]);
  });

  it("tags approvals with their need id", () => {
    collectNotices();
    needs.byThread.t1 = [{ id: "a:7", kind: "approval" }];
    expect(collectNotices()).toEqual([
      { conversationId: "t1", title: "approval", body: "部署", kind: "approval", needId: "a:7" },
    ]);
  });
});
