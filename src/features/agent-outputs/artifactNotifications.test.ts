import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const notification = vi.hoisted(() => ({
  sendDesktopNotification: vi.fn(),
  sendBackgroundNotification: vi.fn(),
}));
vi.mock("../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/notification")>()),
  ...notification,
}));

import type { AgentOutputRow } from "../../generated/commands";
import { initI18n } from "../../i18n";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { publishArtifactOutput } from "./artifactNotifications";
import {
  COMPLETION_ARTIFACT_WINDOW_MS,
  publishTurnSummary,
  resetTurnSummaryNotifications,
  scheduleTurnSummary,
} from "../desktop-notification/turnSummaryNotifications";

const output: AgentOutputRow = {
  id: "output-1",
  idempotency_key: "tool:1",
  workspace_uuid: null,
  thread_id: "thread",
  turn_id: "turn",
  stream_id: "stream",
  tool_call_id: "tool",
  file_name: "report.md",
  stored_path: "C:/report.md",
  file_size: 10,
  mime_type: "text/markdown",
  title: "Report",
  description: "",
  source: "generated",
  primary: true,
  created_at: 1,
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useArtifactOutputStore.setState({
    panelOpen: false,
    unseenIds: [],
    notifiedIds: [],
    items: [],
    nextCursor: null,
    loading: false,
    error: false,
  });
  vi.clearAllMocks();
  resetTurnSummaryNotifications();
});

describe("artifact notifications", () => {
  it("adds one badge per output id and no longer pops a notification per artifact", () => {
    publishArtifactOutput(output);
    publishArtifactOutput(output);

    expect(useArtifactOutputStore.getState().unseenIds).toEqual(["output-1"]);
    // 0.4.5 起产物不再逐件弹系统通知，只计入本轮的合成通知。
    expect(notification.sendDesktopNotification).not.toHaveBeenCalled();
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();
  });

  it("counts each output once in the turn summary of its thread", () => {
    // 同一件产物会被重复投递（重连重放、同一轮里多次落库），只算一件。
    publishArtifactOutput(output);
    publishArtifactOutput(output);
    publishArtifactOutput({ ...output, id: "output-2" });

    publishTurnSummary("thread", "stream");

    expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
    expect(notification.sendBackgroundNotification.mock.calls[0][1]).toBe("2 个产物");
  });

  it("stays in the summary while the thread is running", () => {
    publishArtifactOutput(output, { threadRunning: true });
    expect(notification.sendBackgroundNotification).not.toHaveBeenCalled();
  });

  it("falls back to a background-only single notification, deduped by output id, after the window", () => {
    vi.useFakeTimers();
    try {
      scheduleTurnSummary("thread", "stream");
      vi.advanceTimersByTime(COMPLETION_ARTIFACT_WINDOW_MS);
      notification.sendBackgroundNotification.mockClear();

      publishArtifactOutput(output, { threadRunning: false });
      publishArtifactOutput(output, { threadRunning: false });

      expect(notification.sendDesktopNotification).not.toHaveBeenCalled();
      expect(notification.sendBackgroundNotification).toHaveBeenCalledTimes(1);
      expect(notification.sendBackgroundNotification).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining("Report"),
        { kind: "thread", thread_id: "thread" },
        // 原断言没有 topic：0.4.6 系统通知按主题分开关，产物归「定时与任务」。
        { kind: "info", dedupeKey: "artifact:output-1", topic: "task" },
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
