import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn((..._args: unknown[]) => Promise.resolve());

vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));

import { CMD } from "../../platform/commands";
import { useChatStore } from "../../stores/chatStore";
import { useBackgroundSubagentStore } from "./backgroundSubagentStore";
import { cancelThreadSleeps, installSleepThreadCleanup } from "./sleepThreadCleanup";
import { SLEEP_JOB_KIND, TERMINAL_JOB_KIND } from "./terminalBackground";

const GONE = "thread-gone";
const KEPT = "thread-kept";

function seedJobs(threadId: string) {
  useBackgroundSubagentStore.getState().setThread(threadId, {
    undelivered: 0,
    running: [
      {
        worker_id: `${threadId}-sleep`,
        kind: SLEEP_JOB_KIND,
        name: "sleep",
        title: "稍后复查",
        status: "running",
        started_at_ms: 0,
      },
      {
        worker_id: `${threadId}-term`,
        kind: TERMINAL_JOB_KIND,
        name: "terminal",
        title: "npm run dev",
        status: "running",
        started_at_ms: 0,
      },
    ],
  });
}

function setThreads(ids: string[]) {
  useChatStore.setState({
    threads: ids.map((id) => ({ id, title: id, createdAt: 1, updatedAt: 1, cacheEpoch: 1 })),
  });
}

describe("对话删除时清理 sleep", () => {
  const initialThreads = useChatStore.getState().threads;

  beforeEach(() => {
    useBackgroundSubagentStore.setState({ byThread: {} });
    invokeCmd.mockClear();
  });

  afterEach(() => {
    useChatStore.setState({ threads: initialThreads });
  });

  it("只停 kind=sleep 的登记，走 ✕ 的同一条中止通道", () => {
    seedJobs(GONE);
    expect(cancelThreadSleeps(GONE)).toBe(1);
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_CANCEL_SUBAGENT, {
      threadId: GONE,
      workerId: `${GONE}-sleep`,
    });
  });

  it("没有登记的对话什么都不发", () => {
    expect(cancelThreadSleeps("thread-none")).toBe(0);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("对话从列表里消失时停掉它的 sleep，留下的对话不受影响", () => {
    seedJobs(GONE);
    seedJobs(KEPT);
    setThreads([GONE, KEPT]);
    const stop = installSleepThreadCleanup();
    setThreads([KEPT]);
    stop();
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_CANCEL_SUBAGENT, {
      threadId: GONE,
      workerId: `${GONE}-sleep`,
    });
  });
});
