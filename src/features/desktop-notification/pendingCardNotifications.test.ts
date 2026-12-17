import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));

import {
  approvalNotificationTag,
  planNotificationTag,
  questionNotificationTag,
  retractPendingCardNotification,
} from "./pendingCardNotifications";
import {
  holdPendingConfirmation,
  publishTurnSummary,
  resetTurnSummaryNotifications,
} from "./turnSummaryNotifications";

const RETRACT = "desktop_notify_retract";

function retractedTags(): string[] {
  return mocks.invokeCmd.mock.calls
    .filter(([cmd]) => cmd === RETRACT)
    .map(([, args]) => (args as { request: { tag: string } }).request.tag);
}

describe("pending card notification tags", () => {
  it("tags each card by its own id so different cards never overwrite each other", () => {
    expect(approvalNotificationTag("a1")).toBe("approval:a1");
    expect(questionNotificationTag("a1")).toBe("question:a1");
    expect(approvalNotificationTag("a1")).not.toBe(approvalNotificationTag("a2"));
    expect(planNotificationTag("t1", "turn-1")).toBe("plan:t1:turn-1");
    expect(planNotificationTag("t1", "turn-1")).not.toBe(planNotificationTag("t2", "turn-1"));
  });
});

describe("retractPendingCardNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invokeCmd.mockResolvedValue(true);
  });

  it("asks the host to remove the toast by tag within the thread group", () => {
    retractPendingCardNotification("approval:a1", "thread-1");
    expect(mocks.invokeCmd).toHaveBeenCalledWith("desktop_notify_retract", {
      request: { tag: "approval:a1", target: { kind: "thread", thread_id: "thread-1" } },
    });
  });

  it("falls back to the global group when the thread is unknown", () => {
    retractPendingCardNotification("question:q1", null);
    expect(mocks.invokeCmd).toHaveBeenCalledWith("desktop_notify_retract", {
      request: { tag: "question:q1", target: null },
    });
  });

  it("ignores an empty tag", () => {
    retractPendingCardNotification("", "thread-1");
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });

  it("retracts the merged turn summary only after every pending card in it is handled", () => {
    resetTurnSummaryNotifications();
    for (const tag of ["plan:thread-1:turn-1", "plan:thread-1:turn-0"]) {
      holdPendingConfirmation("thread-1", { tag, title: "t", body: "b", dedupeKey: tag });
    }
    publishTurnSummary("thread-1", "stream-1");

    retractPendingCardNotification("plan:thread-1:turn-1", "thread-1");
    expect(retractedTags()).toEqual(["plan:thread-1:turn-1"]);

    retractPendingCardNotification("plan:thread-1:turn-0", "thread-1");
    expect(retractedTags()).toEqual([
      "plan:thread-1:turn-1",
      "plan:thread-1:turn-0",
      "turn:stream-1",
    ]);
  });
});
