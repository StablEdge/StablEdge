// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notification = vi.hoisted(() => ({
  sendBackgroundNotification: vi.fn(),
}));

vi.mock("../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/notification")>()),
  sendBackgroundNotification: notification.sendBackgroundNotification,
}));

import {
  notifyFocusReply,
  notifyPendingApproval,
  notifyPendingQuestion,
  notifyPlanConfirmation,
  notifyStreamCompleted,
} from "./streamNotifications";
import {
  COMPLETION_ARTIFACT_WINDOW_MS,
  hasHeldConfirmations,
  resetTurnSummaryNotifications,
  settleInterruptedTurn,
} from "../../features/desktop-notification/turnSummaryNotifications";
import {
  MAC_ALERT_GUIDE_REMINDER_ID,
  resetMacAlertGuideForTest,
} from "../../features/desktop-notification/macAlertGuide";
import { useSystemReminderStore } from "../../features/system-reminders/systemReminderStore";
import { STORAGE_KEY } from "../../platform/storage";

function macGuideShown(): boolean {
  return useSystemReminderStore
    .getState()
    .reminders.some((reminder) => reminder.id === MAC_ALERT_GUIDE_REMINDER_ID);
}

const THREAD_TARGET = { kind: "thread", thread_id: "thread-1" };

/** 等用户处理的卡片都带分类、自己的 tag 与两个按钮文案。 */
function actionRequired(tag: string, dedupeKey: string) {
  return {
    kind: "action_required",
    tag,
    viewLabel: expect.any(String),
    dismissLabel: expect.any(String),
    dedupeKey,
  };
}

describe("stream background notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    resetTurnSummaryNotifications();
    resetMacAlertGuideForTest();
    useSystemReminderStore.getState().reset();
    localStorage.removeItem(STORAGE_KEY.SE_MAC_ALERT_GUIDE_DISMISSED_V1);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never shows the macOS alert-style guide on Windows", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    notifyPendingApproval("thread-1", "approval-win-guide", "file_create");
    notifyPlanConfirmation("thread-1", "plan-win-guide");
    // 方案确认先挂起，流中断时按原 tag 补弹。
    settleInterruptedTurn("thread-1");
    platform.mockRestore();
    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(2);
    expect(macGuideShown()).toBe(false);
  });

  it("shows the macOS guide on the first persistent notification only", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    notifyStreamCompleted("thread-1", "stream-mac-guide");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    const afterInfo = macGuideShown();
    notifyPendingApproval("thread-1", "approval-mac-guide", "file_create");
    platform.mockRestore();
    expect(afterInfo).toBe(false);
    expect(macGuideShown()).toBe(true);
  });

  it("shows the macOS guide when a held confirmation is merged into the turn summary", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    notifyPlanConfirmation("thread-1", "plan-mac-guide", "p-mac");
    notifyStreamCompleted("thread-1", "stream-mac-summary");
    expect(macGuideShown()).toBe(false);
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    platform.mockRestore();
    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(macGuideShown()).toBe(true);
  });

  it("notifies once for each pending approval, as a persistent card tagged by approval id", () => {
    notifyPendingApproval("thread-1", "approval-notification-test", "file_create");
    notifyPendingApproval("thread-1", "approval-notification-test", "file_create");

    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(notification.sendBackgroundNotification).toHaveBeenCalledWith(
      expect.any(String),
      "file_create",
      THREAD_TARGET,
      actionRequired(
        "approval:approval-notification-test",
        "thread-1:approval:approval-notification-test",
      ),
    );
  });

  it("gives distinct approvals in one thread distinct tags", () => {
    notifyPendingApproval("thread-1", "approval-distinct-a", "file_create");
    notifyPendingApproval("thread-1", "approval-distinct-b", "file_create");

    const tags = notification.sendBackgroundNotification.mock.calls.map((call) => call[3].tag);
    expect(tags).toEqual(["approval:approval-distinct-a", "approval:approval-distinct-b"]);
  });

  it("keys stream completion by stream and marks it as info", () => {
    notifyStreamCompleted("thread-1", "stream-1");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);

    expect(notification.sendBackgroundNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      THREAD_TARGET,
      { kind: "info", tag: "reply:thread-1", dedupeKey: "thread-1:stream-done:stream-1" },
    );
  });

  it("omits the target when the thread id is empty", () => {
    notifyStreamCompleted("", "stream-2");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);

    expect(notification.sendBackgroundNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      undefined,
      { kind: "info", dedupeKey: ":stream-done:stream-2" },
    );
  });

  it("notifies once when option selection is required, tagged by question id", () => {
    notifyPendingQuestion("thread-1", "question-notification-test", "选择执行方式");
    notifyPendingQuestion("thread-1", "question-notification-test", "选择执行方式");

    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(notification.sendBackgroundNotification).toHaveBeenCalledWith(
      expect.any(String),
      "选择执行方式",
      THREAD_TARGET,
      actionRequired(
        "question:question-notification-test",
        "thread-1:question:question-notification-test",
      ),
    );
  });

  it("holds a plan confirmation until the turn ends instead of notifying at once", () => {
    notifyPlanConfirmation("thread-1", "plan-notification-test", "p1");
    notifyPlanConfirmation("thread-1", "plan-notification-test", "p1");

    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();
    expect(hasHeldConfirmations("thread-1")).toBe(true);

    // 流没正常结束：按原 tag 单独补弹，点击滚到方案卡。
    settleInterruptedTurn("thread-1");
    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(notification.sendBackgroundNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      { ...THREAD_TARGET, segment_id: "plan:p1" },
      actionRequired(
        "plan:thread-1:plan-notification-test",
        "thread-1:plan:thread-1:plan-notification-test",
      ),
    );
  });

  it("merges a held plan confirmation into the completion notification", () => {
    notifyPlanConfirmation("thread-1", "plan-merge-test", "p2");
    notifyStreamCompleted("thread-1", "stream-9");
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);

    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(notification.sendBackgroundNotification).toHaveBeenCalledWith(
      expect.any(String),
      "1 item to confirm",
      { ...THREAD_TARGET, segment_id: "plan:p2" },
      actionRequired("turn:stream-9", "thread-1:stream-done:stream-9"),
    );
  });

  it("anchors the completion notification on the last reply when nothing is pending", () => {
    notifyStreamCompleted("thread-1", "stream-10", "seg-final");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);

    expect(notification.sendBackgroundNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      { ...THREAD_TARGET, segment_id: "seg-final" },
      { kind: "info", tag: "reply:thread-1", dedupeKey: "thread-1:stream-done:stream-10" },
    );
  });

  it("keeps focus no-action replies silent unless something awaits confirmation", () => {
    notifyFocusReply("thread-1", "无需处理。", "focus-1");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();

    notifyPlanConfirmation("thread-1", "focus-plan-test");
    notifyFocusReply("thread-1", "无需处理", "focus-2");
    vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(notification.sendBackgroundNotification.mock.calls[0][3]).toMatchObject({
      kind: "action_required",
      tag: "turn:focus-2",
    });
  });
});
