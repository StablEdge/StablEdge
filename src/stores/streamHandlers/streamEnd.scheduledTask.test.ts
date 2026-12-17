/**
 * 定时轮收尾：`systemOrigin = scheduled_task` 的一轮不发通用「任务完成」通知（结束通知只由
 * 「对话定时」收件箱在运行记录进入终态时发），普通轮照旧发；专注会话下定时轮照常远程转发、
 * 不发专注通知，且不留登记（完成通知 / 等后台空闲）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../../features/chat/system-turn/constants";
import {
  flushTurnCompletion,
  resetTurnCompletionForTests,
  setTurnCompletionIdleWatcher,
} from "../../features/background-subagents/turnCompletionNotice";
import { useFocusStore } from "../../features/focus/focusStore";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEnd } from "./streamEnd";
import type { StreamContext } from "./streamSegments";

const streamNotificationState = vi.hoisted(() => ({
  notifyStreamCompleted: vi.fn(),
  notifyFocusReply: vi.fn(),
}));
const focusRemoteState = vi.hoisted(() => ({ relayFocusReply: vi.fn() }));
const turnSummaryState = vi.hoisted(() => ({
  awaitTurnSummary: vi.fn(),
  flushTurnSummary: vi.fn(),
  hasHeldConfirmations: vi.fn((_threadId: string) => false),
  settleInterruptedTurn: vi.fn(),
}));

vi.mock("./streamNotifications", () => streamNotificationState);
vi.mock("../../features/focus/focusRemotePush", () => focusRemoteState);
vi.mock("../../features/desktop-notification/turnSummaryNotifications", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../features/desktop-notification/turnSummaryNotifications")
  >()),
  ...turnSummaryState,
}));
vi.mock("../../features/enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

const TID = "thread-sched";
const USER_TURN = "turn-user-1";
const TURN = "turn-assistant-1";

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: initial },
    statusTextByThread: {},
    streamingByThread: {},
    completedUnreadThreadIds: [],
    activeThreadId: TID,
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return ctx;
}

function turn(userMetadata?: ChatSegment["metadata"]): ChatSegment[] {
  return [
    createSegment(TID, USER_TURN, 1, "user", "user", "每天 9 点汇总", { metadata: userMetadata }),
    createSegment(TID, TURN, 2, "assistant", "assistant_final", "汇总如下"),
  ];
}

describe("定时轮不发通用完成通知", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTurnCompletionForTests();
    useFocusStore.setState({ sessionByThread: {} });
  });

  it("scheduled_task 轮：只结算挂起项，不发 notifyStreamCompleted", () => {
    const ctx = createCtx(turn({ systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK }));

    handleStreamEnd({ type: "done" }, ctx);

    expect(streamNotificationState.notifyStreamCompleted).not.toHaveBeenCalled();
    expect(streamNotificationState.notifyFocusReply).not.toHaveBeenCalled();
    expect(focusRemoteState.relayFocusReply).not.toHaveBeenCalled();
    expect(turnSummaryState.awaitTurnSummary).not.toHaveBeenCalled();
    // 先发出上一轮还开着的晚到窗口，再结算（挂起的待确认各自补弹）。
    expect(turnSummaryState.flushTurnSummary).toHaveBeenCalledWith(TID);
    expect(turnSummaryState.settleInterruptedTurn).toHaveBeenCalledWith(TID);
    expect(turnSummaryState.flushTurnSummary.mock.invocationCallOrder[0]).toBeLessThan(
      turnSummaryState.settleInterruptedTurn.mock.invocationCallOrder[0],
    );
  });

  it("scheduled_task 轮 + 专注会话：照常远程转发，不发专注通知与完成通知", () => {
    useFocusStore.setState({
      sessionByThread: { [TID]: { startedAt: Date.now(), watches: [], changes: [] } },
    });
    const ctx = createCtx(turn({ systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK }));

    handleStreamEnd({ type: "done" }, ctx);

    expect(focusRemoteState.relayFocusReply).toHaveBeenCalledWith(TID, "汇总如下");
    expect(streamNotificationState.notifyFocusReply).not.toHaveBeenCalled();
    expect(streamNotificationState.notifyStreamCompleted).not.toHaveBeenCalled();
    expect(turnSummaryState.settleInterruptedTurn).toHaveBeenCalledWith(TID);
  });

  it("scheduled_task 轮不登记完成通知：后台空闲后也不会补发", () => {
    const watcher = vi.fn();
    setTurnCompletionIdleWatcher(watcher);
    const ctx = createCtx(turn({ systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK }));

    handleStreamEnd({ type: "done" }, ctx);
    flushTurnCompletion(TID);

    expect(watcher).not.toHaveBeenCalled();
    expect(streamNotificationState.notifyStreamCompleted).not.toHaveBeenCalled();
  });

  it("普通轮 + 专注会话：转发并发专注通知（对照）", () => {
    useFocusStore.setState({
      sessionByThread: { [TID]: { startedAt: Date.now(), watches: [], changes: [] } },
    });
    const ctx = createCtx(turn());

    handleStreamEnd({ type: "done" }, ctx);

    expect(focusRemoteState.relayFocusReply).toHaveBeenCalledWith(TID, "汇总如下");
    expect(streamNotificationState.notifyFocusReply).toHaveBeenCalledOnce();
  });

  it.each([false, true])("专注会话：通知与转发只带本轮结论（定时轮：%s）", (scheduled) => {
    useFocusStore.setState({
      sessionByThread: { [TID]: { startedAt: Date.now(), watches: [], changes: [] } },
    });
    const [user] = turn(scheduled ? { systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK } : undefined);
    const it1 = { modelIterationId: "it1" };
    const ctx = createCtx([
      user,
      createSegment(TID, TURN, 2, "assistant", "assistant_final", "先查一下。", it1),
      createSegment(TID, TURN, 3, "assistant", "tool_call", "{}", { ...it1, toolCallId: "c1" }),
      createSegment(TID, TURN, 4, "assistant", "tool_result", "ok", { ...it1, toolCallId: "c1" }),
      createSegment(TID, TURN, 5, "assistant", "assistant_final", "汇总如下", {
        modelIterationId: "it2",
      }),
    ]);

    handleStreamEnd({ type: "done" }, ctx);

    expect(focusRemoteState.relayFocusReply).toHaveBeenCalledWith(TID, "汇总如下");
    if (!scheduled) {
      expect(streamNotificationState.notifyFocusReply.mock.calls[0][1]).toBe("汇总如下");
    }
  });

  it("普通轮：照常发 notifyStreamCompleted", () => {
    const ctx = createCtx(turn());

    handleStreamEnd({ type: "done" }, ctx);

    expect(turnSummaryState.awaitTurnSummary).toHaveBeenCalledWith(TID);
    expect(streamNotificationState.notifyStreamCompleted).toHaveBeenCalledOnce();
    expect(streamNotificationState.notifyStreamCompleted.mock.calls[0][0]).toBe(TID);
    expect(turnSummaryState.settleInterruptedTurn).not.toHaveBeenCalled();
  });
});
