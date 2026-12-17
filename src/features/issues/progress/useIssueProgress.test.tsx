import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { CMD } from "../../../platform/commands";
import { EVENT, SSE_AGENT_EVENT } from "../../../platform/events";

const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCommand,
}));
type Handler = (event: { payload: Record<string, unknown> }) => void;
const handlers = vi.hoisted(() => new Map<string, Handler>());
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async (name: string, handler: Handler) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  }),
}));

import { STREAM_SAVE_INTERVAL_MS } from "../../../stores/chatPersistence";
import { issueRecord } from "../issueTestFixtures";
import { PROGRESS_EVENT_SETTLE_EXTRA_MS, PROGRESS_FALLBACK_MS } from "./constants";
import { IssueProgressSection } from "./IssueProgressSection";

const PLAN = {
  done: 1,
  total: 2,
  lastActivityAt: 0,
  steps: [
    { title: "第一步", status: "completed" },
    { title: "第二步", status: "in_progress" },
  ],
};
const SETTLE_MS = STREAM_SAVE_INTERVAL_MS + PROGRESS_EVENT_SETTLE_EXTRA_MS;

function progressCalls(): number {
  return invokeCommand.mock.calls.filter(([cmd]) => cmd === CMD.ISSUE_PROGRESS).length;
}

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("useIssueProgress refresh rhythm", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeCommand.mockReset();
    invokeCommand.mockResolvedValue(PLAN);
    handlers.clear();
    setVisibility("visible");
  });
  afterEach(() => {
    vi.useRealTimers();
    setVisibility("visible");
  });

  it("does not request while the page is hidden and resumes when shown", async () => {
    setVisibility("hidden");
    render(<IssueProgressSection issue={issueRecord()} now={0} />);
    await flush(PROGRESS_FALLBACK_MS * 3);
    expect(progressCalls()).toBe(0);
    setVisibility("visible");
    await flush();
    expect(progressCalls()).toBe(1);
  });

  it("stops polling when hidden after loading", async () => {
    render(<IssueProgressSection issue={issueRecord()} now={0} />);
    await flush();
    expect(progressCalls()).toBe(1);
    setVisibility("hidden");
    await flush(PROGRESS_FALLBACK_MS * 3);
    expect(progressCalls()).toBe(1);
  });

  it("polls on the fallback interval and stops once the issue ends or the panel closes", async () => {
    const { rerender, unmount } = render(<IssueProgressSection issue={issueRecord()} now={0} />);
    await flush();
    await flush(PROGRESS_FALLBACK_MS);
    expect(progressCalls()).toBe(2);
    rerender(<IssueProgressSection issue={issueRecord({ phase: "ended" })} now={0} />);
    await flush(PROGRESS_FALLBACK_MS * 3);
    expect(progressCalls()).toBe(2);
    unmount();

    invokeCommand.mockClear();
    const second = render(<IssueProgressSection issue={issueRecord({ stopped: true })} now={0} />);
    await flush(PROGRESS_FALLBACK_MS * 3);
    expect(progressCalls()).toBe(1);
    second.unmount();
    await flush(PROGRESS_FALLBACK_MS * 3);
    expect(progressCalls()).toBe(1);
  });

  it("backs off after failures, keeps the last data, and recovers on success", async () => {
    render(<IssueProgressSection issue={issueRecord()} now={0} />);
    await flush();
    expect(screen.getByTestId("issue-progress")).toBeTruthy();
    invokeCommand.mockRejectedValue(new Error("db"));
    await flush(PROGRESS_FALLBACK_MS);
    expect(progressCalls()).toBe(2);
    expect(screen.getByTestId("issue-progress-stale")).toBeTruthy();
    expect(screen.getAllByText(/第一步/).length).toBe(1);
    // 第一次失败后间隔翻倍：一倍兜底间隔时还不该再读。
    await flush(PROGRESS_FALLBACK_MS);
    expect(progressCalls()).toBe(2);
    await flush(PROGRESS_FALLBACK_MS);
    expect(progressCalls()).toBe(3);
    invokeCommand.mockResolvedValue(PLAN);
    await flush(PROGRESS_FALLBACK_MS * 4);
    expect(progressCalls()).toBe(4);
    expect(screen.queryByTestId("issue-progress-stale")).toBeNull();
    await flush(PROGRESS_FALLBACK_MS);
    expect(progressCalls()).toBe(5);
  });

  it("refreshes after a todo_update frame or idle signal from the assignee thread", async () => {
    render(<IssueProgressSection issue={issueRecord()} now={0} />);
    await flush();
    expect(progressCalls()).toBe(1);
    const stream = handlers.get(EVENT.HOST.AGENT_STREAM);
    const idle = handlers.get(EVENT.HOST.AGENT_THREAD_IDLE);
    expect(stream && idle).toBeTruthy();
    stream?.({ payload: { type: SSE_AGENT_EVENT.TODO_UPDATE, stream_thread_id: "other" } });
    stream?.({ payload: { type: SSE_AGENT_EVENT.TOKEN, stream_thread_id: "thread-exec" } });
    await flush(SETTLE_MS);
    expect(progressCalls()).toBe(1);
    stream?.({ payload: { type: SSE_AGENT_EVENT.TODO_UPDATE, stream_thread_id: "thread-exec" } });
    stream?.({ payload: { type: SSE_AGENT_EVENT.TODO_UPDATE, stream_thread_id: "thread-exec" } });
    await flush(SETTLE_MS);
    expect(progressCalls()).toBe(2);
    idle?.({ payload: { thread_id: "thread-exec", released_at_ms: 1 } });
    await flush(SETTLE_MS);
    expect(progressCalls()).toBe(3);
  });
});
