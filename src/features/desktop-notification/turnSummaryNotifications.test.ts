import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const notification = vi.hoisted(() => ({
  sendBackgroundNotification: vi.fn(),
  retractDesktopNotification: vi.fn(),
}));

vi.mock("../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/notification")>()),
  sendBackgroundNotification: notification.sendBackgroundNotification,
  retractDesktopNotification: notification.retractDesktopNotification,
}));

import { initI18n, tChat } from "../../i18n";
import {
  awaitTurnSummary,
  COMPLETION_ARTIFACT_WINDOW_MS,
  discardTurnSummary,
  flushTurnSummary,
  formatTurnSummaryCounts,
  hasHeldConfirmations,
  holdPendingConfirmation,
  noteTurnArtifact,
  publishTurnSummary,
  resetTurnSummaryNotifications,
  resolvePendingConfirmation,
  scheduleTurnSummary,
  settleInterruptedTurn,
  type HeldConfirmation,
} from "./turnSummaryNotifications";

const TID = "thread-1";
function replyInfo(turn: string) {
  return { kind: "info", tag: `reply:${TID}`, dedupeKey: `${TID}:stream-done:${turn}` };
}

function held(tag: string, anchorId?: string): HeldConfirmation {
  return { tag, title: "方案待确认", body: "请确认", dedupeKey: `${TID}:${tag}`, anchorId };
}

function lastCall() {
  const calls = notification.sendBackgroundNotification.mock.calls;
  const [title, body, target, options] = calls[calls.length - 1];
  return { title, body, target, options };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.clearAllMocks();
  resetTurnSummaryNotifications();
});

describe("turn summary notification", () => {
  it("merges two artifacts and one pending confirmation into one reminder", () => {
    noteTurnArtifact(TID, "out-1");
    noteTurnArtifact(TID, "out-2");
    holdPendingConfirmation(TID, held("plan:thread-1:turn-1", "plan:p1"));

    expect(publishTurnSummary(TID, "stream-1")).toBe(true);

    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    const { title, body, target, options } = lastCall();
    expect(title).toBe("等你确认");
    expect(body).toBe("2 个产物，1 项待确认");
    // 点击跳到待确认的方案卡。
    expect(target).toEqual({ kind: "thread", thread_id: TID, segment_id: "plan:p1" });
    expect(options).toMatchObject({
      kind: "action_required",
      tag: "turn:stream-1",
      dedupeKey: `${TID}:stream-done:stream-1`,
      viewLabel: expect.any(String),
      dismissLabel: expect.any(String),
    });
  });

  it("is plain info without pending wording when only artifacts were produced", () => {
    noteTurnArtifact(TID, "out-1");
    publishTurnSummary(TID, "stream-1", { anchorId: "seg-final" });

    const { title, body, target, options } = lastCall();
    expect(title).toBe("已回复");
    expect(body).toBe("1 个产物");
    expect(body).not.toContain("待确认");
    expect(target).toEqual({ kind: "thread", thread_id: TID, segment_id: "seg-final" });
    expect(options).toEqual(replyInfo("stream-1"));
  });

  it("omits the artifact wording when only confirmations are pending", () => {
    holdPendingConfirmation(TID, held("plan:a"));
    holdPendingConfirmation(TID, held("plan:b"));
    publishTurnSummary(TID, "stream-1");

    expect(lastCall().body).toBe("2 项待确认");
  });

  it("falls back to the plain completion text when nothing was produced", () => {
    publishTurnSummary(TID, "stream-1");
    const { title, body, target } = lastCall();
    expect(title).toBe("已回复");
    expect(body).toBe("Agent 已完成回复，点击查看");
    expect(target).toEqual({ kind: "thread", thread_id: TID });
  });

  it("counts a re-delivered artifact once and clears counts after publishing", () => {
    noteTurnArtifact(TID, "out-1");
    noteTurnArtifact(TID, "out-1");
    publishTurnSummary(TID, "stream-1");
    expect(lastCall().body).toBe("1 个产物");

    publishTurnSummary(TID, "stream-2");
    expect(lastCall().body).not.toContain("产物");
  });

  it("keeps threads apart", () => {
    noteTurnArtifact("thread-2", "out-x");
    publishTurnSummary(TID, "stream-1");
    expect(lastCall().body).not.toContain("产物");
  });

  it("re-sends held confirmations individually when the turn is interrupted", () => {
    noteTurnArtifact(TID, "out-1");
    holdPendingConfirmation(TID, held("plan:thread-1:turn-1", "plan:p1"));

    settleInterruptedTurn(TID);

    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    const { title, body, target, options } = lastCall();
    expect(title).toBe("方案待确认");
    expect(body).toBe("请确认");
    expect(target).toEqual({ kind: "thread", thread_id: TID, segment_id: "plan:p1" });
    expect(options).toMatchObject({
      kind: "action_required",
      tag: "plan:thread-1:turn-1",
      dedupeKey: `${TID}:plan:thread-1:turn-1`,
    });
    // 中断的一轮不报产物数，也不会再被下一次合成算进去。
    expect(hasHeldConfirmations(TID)).toBe(false);
    publishTurnSummary(TID, "stream-2");
    expect(lastCall().body).not.toContain("产物");
  });

  it("sends nothing on interruption when nothing was held", () => {
    noteTurnArtifact(TID, "out-1");
    settleInterruptedTurn(TID);
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();
  });

  it("retracts the summary only after every merged confirmation is handled", () => {
    holdPendingConfirmation(TID, held("plan:a"));
    holdPendingConfirmation(TID, held("plan:b"));
    publishTurnSummary(TID, "stream-1");

    resolvePendingConfirmation("plan:a", TID);
    expect(notification.retractDesktopNotification).not.toHaveBeenCalled();

    resolvePendingConfirmation("plan:b", TID);
    expect(notification.retractDesktopNotification).toHaveBeenCalledWith("turn:stream-1", {
      kind: "thread",
      thread_id: TID,
    });
    resolvePendingConfirmation("plan:b", TID);
    expect(notification.retractDesktopNotification).toHaveBeenCalledTimes(1);
  });

  it("drops a confirmation handled before the turn ended", () => {
    holdPendingConfirmation(TID, held("plan:a"));
    resolvePendingConfirmation("plan:a", TID);
    publishTurnSummary(TID, "stream-1");
    expect(lastCall().options).toMatchObject({ kind: "info" });
  });

  it("does not retract anything for an info-only summary", () => {
    publishTurnSummary(TID, "stream-1");
    resolvePendingConfirmation("plan:a", TID);
    expect(notification.retractDesktopNotification).not.toHaveBeenCalled();
  });

  it("discards counts and held confirmations when the turn is withdrawn", () => {
    noteTurnArtifact(TID, "out-1");
    holdPendingConfirmation(TID, held("plan:a"));
    discardTurnSummary(TID);
    settleInterruptedTurn(TID);
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();
  });

  it("focus replies carry the counts, and stay quiet only when nothing needs attention", () => {
    const lead = { title: "专注", text: "" };
    expect(publishTurnSummary(TID, "s1", { lead })).toBe(false);
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();

    holdPendingConfirmation(TID, held("plan:a"));
    expect(publishTurnSummary(TID, "s2", { lead })).toBe(true);
    expect(lastCall().title).toBe("专注");
    expect(lastCall().body).toBe("1 项待确认");

    noteTurnArtifact(TID, "out-1");
    publishTurnSummary(TID, "s3", { lead: { title: "专注", text: "端口被占用" } });
    expect(lastCall().body).toBe("端口被占用 · 1 个产物");
    expect(lastCall().options).toMatchObject({ kind: "info" });
  });

  it("omits the target when the thread id is empty", () => {
    publishTurnSummary("", "stream-1");
    expect(lastCall().target).toBeUndefined();
  });
});

describe("late artifact window", () => {
  const AFTER_WINDOW_MS = 1;
  /** 对话已不在跑时到达的产物：不并入合成通知时走单发。 */
  const alone = vi.fn();
  function lateArtifact(id: string) {
    noteTurnArtifact(TID, id, { threadRunning: false, notifyAlone: () => alone(id) });
  }
  function summaries() {
    return notification.sendBackgroundNotification.mock.calls.filter(([, , , options]) =>
      String(options.dedupeKey).includes("stream-done"),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    alone.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts an artifact that arrives after done but inside the window", () => {
    noteTurnArtifact(TID, "in-turn", { threadRunning: true, notifyAlone: alone });
    scheduleTurnSummary(TID, "stream-1", { anchorId: "seg-final" });
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();

    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS - AFTER_WINDOW_MS);
    lateArtifact("late-1");
    vi.advanceTimersByTime(AFTER_WINDOW_MS);

    expect(alone).not.toHaveBeenCalled();
    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(lastCall().body).toBe("2 个产物");
    expect(lastCall().target).toEqual({ kind: "thread", thread_id: TID, segment_id: "seg-final" });
  });

  it("also counts artifacts arriving while the summary waits for background idle", () => {
    awaitTurnSummary(TID);
    lateArtifact("idle-wait-1");
    scheduleTurnSummary(TID, "stream-1");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);

    expect(alone).not.toHaveBeenCalled();
    expect(lastCall().body).toBe("1 个产物");
  });

  it("sends an artifact alone when it arrives after the summary and window, never silently", () => {
    scheduleTurnSummary(TID, "stream-1");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    expect(summaries()).toHaveLength(1);
    expect(lastCall().body).toBe("Agent 已完成回复，点击查看");

    lateArtifact("later-1");
    expect(alone).toHaveBeenCalledTimes(1);
    expect(alone).toHaveBeenCalledWith("later-1");
    // 单发的产物不会再被下一次合成算进去。
    publishTurnSummary(TID, "stream-2");
    expect(lastCall().body).not.toContain("产物");
  });

  it("sends only one summary when done arrives twice within the window", () => {
    noteTurnArtifact(TID, "out-1");
    scheduleTurnSummary(TID, "stream-1");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS - AFTER_WINDOW_MS);
    scheduleTurnSummary(TID, "stream-wake");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);

    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(lastCall().body).toBe("1 个产物");
    expect(lastCall().options).toEqual(replyInfo("stream-wake"));
  });

  it("counts a late artifact into the pending reminder and retracts it by the same turn tag", () => {
    holdPendingConfirmation(TID, held("plan:thread-1:turn-1", "plan:p1"));
    scheduleTurnSummary(TID, "stream-1");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS - AFTER_WINDOW_MS);
    lateArtifact("late-1");
    vi.advanceTimersByTime(AFTER_WINDOW_MS);

    expect(alone).not.toHaveBeenCalled();
    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    const { title, body, target, options } = lastCall();
    expect(title).toBe("等你确认");
    expect(body).toBe("1 个产物，1 项待确认");
    expect(target).toEqual({ kind: "thread", thread_id: TID, segment_id: "plan:p1" });
    expect(options).toMatchObject({ kind: "action_required", tag: "turn:stream-1" });

    resolvePendingConfirmation("plan:thread-1:turn-1", TID);
    expect(notification.retractDesktopNotification).toHaveBeenCalledWith("turn:stream-1", {
      kind: "thread",
      thread_id: TID,
    });
  });

  it("on error / abort reports no artifact count and does not fall back to single sends", () => {
    noteTurnArtifact(TID, "fail-1", { threadRunning: true, notifyAlone: alone });
    settleInterruptedTurn(TID);
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();
    expect(alone).not.toHaveBeenCalled();

    // 窗口开着时被中止：窗口作废，不再发汇总。
    noteTurnArtifact(TID, "abort-1", { threadRunning: true, notifyAlone: alone });
    scheduleTurnSummary(TID, "stream-1");
    settleInterruptedTurn(TID);
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();
    expect(alone).not.toHaveBeenCalled();
  });

  it("flushes an open window immediately and only once; does nothing without a window", () => {
    flushTurnSummary(TID);
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();

    noteTurnArtifact(TID, "out-1");
    scheduleTurnSummary(TID, "stream-1", { anchorId: "seg-final" });
    flushTurnSummary(TID);
    settleInterruptedTurn(TID);

    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(lastCall().body).toBe("1 个产物");
    expect(lastCall().target).toEqual({ kind: "thread", thread_id: TID, segment_id: "seg-final" });
    expect(lastCall().options).toEqual(replyInfo("stream-1"));
    flushTurnSummary(TID);
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS * 2);
    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
  });
});

describe("formatTurnSummaryCounts", () => {
  it("picks singular and plural wording in both languages", async () => {
    expect(formatTurnSummaryCounts(1, 1)).toBe("1 个产物，1 项待确认");
    expect(formatTurnSummaryCounts(3, 0)).toBe("3 个产物");
    expect(formatTurnSummaryCounts(0, 0)).toBe("");

    await initI18n("en-US");
    try {
      const sep = tChat("notify.turnSummary.separator");
      expect(formatTurnSummaryCounts(1, 1)).toBe(
        tChat("notify.turnSummary.artifacts.single") +
          sep +
          tChat("notify.turnSummary.pending.single"),
      );
      expect(formatTurnSummaryCounts(2, 3)).toBe(
        tChat("notify.turnSummary.artifacts.multiple", { count: 2 }) +
          sep +
          tChat("notify.turnSummary.pending.multiple", { count: 3 }),
      );
    } finally {
      await initI18n("zh-CN");
    }
  });
});
