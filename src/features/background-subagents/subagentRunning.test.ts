import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { subagentThreadId } from "../../entities/chat/workerTypes";
import { isSubagentTabRunning } from "./subagentRunning";

function group(workers: Array<{ id: string; status: string; instanceThreadId?: string }>) {
  return [
    {
      segType: "worker_group",
      metadata: { workerGroup: { workers, allDone: false } },
    },
  ] as unknown as ChatSegment[];
}

const tab = (threadId: string) => ({
  threadId,
  parentThreadId: "parent",
  workspaceUuid: null,
  title: "w",
});

describe("isSubagentTabRunning", () => {
  it("matches the worker by derived or instance thread id", () => {
    expect(
      isSubagentTabRunning(
        tab(subagentThreadId("w1")),
        group([{ id: "w1", status: "running" }]),
        [],
      ),
    ).toBe(true);
    expect(
      isSubagentTabRunning(
        tab("inst-1"),
        group([{ id: "w2", status: "pending", instanceThreadId: "inst-1" }]),
        [],
      ),
    ).toBe(true);
  });

  it("stays running while the background poller still reports the worker", () => {
    const segments = group([{ id: "w1", status: "done" }]);
    const polled = [{ worker_id: "w1", name: "", title: "", status: "running", started_at_ms: 0 }];
    expect(isSubagentTabRunning(tab(subagentThreadId("w1")), segments, polled)).toBe(true);
    expect(isSubagentTabRunning(tab(subagentThreadId("w1")), segments, [])).toBe(false);
  });
});
