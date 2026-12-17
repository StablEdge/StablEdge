/**
 * 收尾与「完成 + 产物 + 待确认」合成通知的接线（0.4.5 §二十五 25-1）：
 * - 正常 done：产物与挂起的方案确认合成一条；有待确认时不等后台空闲，只等晚到产物窗口；
 * - error / 用户中止：不报产物数，挂起的方案确认按原 tag 各自补弹。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEnd } from "./streamEnd";
import { notifyPlanConfirmation } from "./streamNotifications";
import type { StreamContext } from "./streamSegments";
import {
  resetTurnCompletionForTests,
  setTurnCompletionIdleWatcher,
} from "../../features/background-subagents/turnCompletionNotice";
import {
  COMPLETION_ARTIFACT_WINDOW_MS,
  noteTurnArtifact,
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

const TID = "thread-summary";
const TURN = "turn-summary-1";
const STREAM = "stream-summary-1";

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

function reply(content: string): ChatSegment {
  return createSegment(TID, TURN, 1, "assistant", "assistant_final", content);
}

function sent() {
  return notification.sendBackgroundNotification.mock.calls;
}

describe("handleStreamEnd 合成通知", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    resetTurnCompletionForTests();
    resetTurnSummaryNotifications();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("2 个产物 + 1 项待确认：只弹一条，点击滚到方案卡，且不等后台空闲", () => {
    const watcher = vi.fn();
    setTurnCompletionIdleWatcher(watcher);
    noteTurnArtifact(TID, "artifact-1");
    noteTurnArtifact(TID, "artifact-2");
    noteTurnArtifact(TID, "artifact-2");
    notifyPlanConfirmation(TID, "summary-turn-a", "plan-9");
    expect(sent()).toHaveLength(0);

    handleStreamEnd({ type: "done" }, createCtx([reply("方案如下")]));

    expect(watcher).not.toHaveBeenCalled();
    expect(sent()).toHaveLength(0);
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    expect(sent()).toHaveLength(1);
    const [, body, target, options] = sent()[0];
    expect(body).toBe("方案如下 · 2 artifacts, 1 item to confirm");
    expect(target).toEqual({ kind: "thread", thread_id: TID, segment_id: "plan:plan-9" });
    expect(options).toMatchObject({
      kind: "action_required",
      tag: `turn:${STREAM}`,
      dedupeKey: `${TID}:stream-done:${STREAM}`,
    });
  });

  it("没有待确认：普通完成通知，正文是回复第一行加产物数，点击滚到本轮最后一段回复", () => {
    noteTurnArtifact(TID, "artifact-1");
    const last = reply("写完了");

    handleStreamEnd({ type: "done" }, createCtx([last]));
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);

    expect(sent()).toHaveLength(1);
    const [, body, target, options] = sent()[0];
    expect(body).toBe("写完了 · 1 artifact");
    expect(target).toEqual({ kind: "thread", thread_id: TID, segment_id: last.id });
    expect(options).toEqual({
      kind: "info",
      tag: `reply:${TID}`,
      dedupeKey: `${TID}:stream-done:${STREAM}`,
    });
  });

  it("出错：不报产物数，挂起的方案确认按原 tag 单独补弹", () => {
    noteTurnArtifact(TID, "artifact-1");
    notifyPlanConfirmation(TID, "summary-turn-b", "plan-err");

    handleStreamEnd(
      { type: "error", code: "UPSTREAM_DISCONNECT", message: "x" },
      createCtx([reply("一半")]),
    );
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);

    expect(sent()).toHaveLength(1);
    const [, body, target, options] = sent()[0];
    expect(body).not.toContain("artifact");
    expect(target).toMatchObject({ segment_id: "plan:plan-err" });
    expect(options).toMatchObject({ tag: `plan:${TID}:summary-turn-b` });
  });

  it("用户中止：同样只补弹方案确认；没有挂起项时什么都不发", () => {
    noteTurnArtifact(TID, "artifact-1");
    handleStreamEnd({ type: "done", reason: "aborted" }, createCtx([reply("停")]));
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    expect(sent()).toHaveLength(0);

    notifyPlanConfirmation(TID, "summary-turn-c", "plan-abort");
    handleStreamEnd({ type: "done", reason: "aborted" }, createCtx([reply("停")]));
    expect(sent()).toHaveLength(1);
    expect(sent()[0][3]).toMatchObject({ tag: `plan:${TID}:summary-turn-c` });
  });

  it("窗口期内新一轮出错：上一轮的合成通知立即发出且只发一条", () => {
    noteTurnArtifact(TID, "artifact-1");
    handleStreamEnd({ type: "done" }, createCtx([reply("写完了")]));
    expect(sent()).toHaveLength(0);

    handleStreamEnd(
      { type: "error", code: "UPSTREAM_DISCONNECT", message: "x" },
      createCtx([reply("一半")]),
    );

    expect(sent()).toHaveLength(1);
    const [, body, , options] = sent()[0];
    expect(body).toBe("写完了 · 1 artifact");
    expect(options).toEqual({
      kind: "info",
      tag: `reply:${TID}`,
      dedupeKey: `${TID}:stream-done:${STREAM}`,
    });
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS * 2);
    expect(sent()).toHaveLength(1);
  });

  it("窗口期内新一轮被中止：上一轮的合成通知作废，不发", () => {
    noteTurnArtifact(TID, "artifact-1");
    handleStreamEnd({ type: "done" }, createCtx([reply("写完了")]));

    handleStreamEnd({ type: "done", reason: "aborted" }, createCtx([reply("停")]));
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS * 2);

    expect(sent()).toHaveLength(0);
  });
});
