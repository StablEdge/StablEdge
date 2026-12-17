import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCommand,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { issueRecord } from "../issueTestFixtures";
import { minutesSince } from "../issueTime";
import { IssueProgressSection } from "./IssueProgressSection";
import { progressLive, progressPercent, progressRetryDelay, showsProgress } from "./progressLogic";
import { PROGRESS_BACKOFF_MAX_MS, PROGRESS_FALLBACK_MS } from "./constants";

const NOW = 1_000_000_000;
const MINUTE = 60_000;

describe("IssueProgressSection", () => {
  beforeEach(() => invokeCommand.mockReset());

  it("shows done / total and one node per step with its status", async () => {
    invokeCommand.mockResolvedValue({
      done: 1,
      total: 3,
      lastActivityAt: NOW,
      steps: [
        { title: "读需求", status: "completed" },
        { title: "抓取 E 家", status: "in_progress" },
        { title: "汇总成对比表", status: "pending" },
      ],
    });
    render(<IssueProgressSection issue={issueRecord()} now={NOW} />);
    const section = await screen.findByTestId("issue-progress");
    expect(invokeCommand).toHaveBeenCalledWith(CMD.ISSUE_PROGRESS, { issueId: "iss-1" });
    expect(section.textContent).toMatch(/1 \/ 3|issues\.progress\.count/);
    const steps = section.querySelectorAll("li[data-step-status]");
    expect(Array.from(steps).map((step) => step.getAttribute("data-step-status"))).toEqual([
      "completed",
      "in_progress",
      "pending",
    ]);
    expect(screen.queryByTestId("issue-progress-idle")).toBeNull();
  });

  it("falls back to the last activity when the Agent reported no plan", async () => {
    invokeCommand.mockResolvedValue({
      done: 0,
      total: 0,
      steps: [],
      lastActivityAt: NOW - 5 * MINUTE,
    });
    render(<IssueProgressSection issue={issueRecord()} now={NOW} />);
    const idle = await screen.findByTestId("issue-progress-idle");
    expect(idle.textContent).toMatch(/issues\.progress\.noPlan|进行中/);
    expect(document.querySelectorAll("li[data-step-status]")).toHaveLength(0);
  });

  it("stays hidden for self-owned or ended issues and on malformed results", async () => {
    expect(showsProgress(issueRecord({ assigneeKind: "self", assigneeThreadId: null }))).toBe(
      false,
    );
    expect(showsProgress(issueRecord({ phase: "ended" }))).toBe(false);
    invokeCommand.mockResolvedValue({ total: "x" });
    render(<IssueProgressSection issue={issueRecord()} now={NOW} />);
    await waitFor(() => expect(invokeCommand).toHaveBeenCalled());
    expect(screen.queryByTestId("issue-progress")).toBeNull();
  });
});

describe("progressLive / progressRetryDelay", () => {
  it("keeps refreshing only while the issue is still running", () => {
    expect(progressLive(issueRecord())).toBe(true);
    expect(progressLive(issueRecord({ stopped: true }))).toBe(false);
    expect(progressLive(issueRecord({ phase: "ended" }))).toBe(false);
  });

  it("doubles after each failure up to the cap", () => {
    expect(progressRetryDelay(0)).toBe(PROGRESS_FALLBACK_MS);
    expect(progressRetryDelay(1)).toBe(PROGRESS_FALLBACK_MS * 2);
    expect(progressRetryDelay(2)).toBe(PROGRESS_FALLBACK_MS * 4);
    expect(progressRetryDelay(20)).toBe(PROGRESS_BACKOFF_MAX_MS);
  });
});

describe("progressPercent", () => {
  it("rounds and treats no plan as zero", () => {
    expect(progressPercent(1, 3)).toBe(33);
    expect(progressPercent(5, 5)).toBe(100);
    expect(progressPercent(0, 0)).toBe(0);
  });
});

describe("minutesSince", () => {
  it("floors to whole minutes and never goes negative", () => {
    expect(minutesSince(NOW - 90_000, NOW)).toBe(1);
    expect(minutesSince(NOW - 30_000, NOW)).toBe(0);
    expect(minutesSince(NOW + MINUTE, NOW)).toBe(0);
  });
});
