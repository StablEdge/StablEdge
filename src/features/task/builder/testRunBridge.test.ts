import { describe, expect, it } from "vitest";
import { TASK_BUILDER_RESULT_MAX_CHARS } from "../constants";
import type { TaskRunRecord } from "../types";
import { builderRunDetail, summarizeBuilderRun } from "./testRunBridge";

const record: TaskRunRecord = {
  schemaVersion: 1,
  runId: "run-1",
  taskId: "task-1",
  trigger: "manual",
  status: "failed",
  startedAt: "2026-07-10T00:00:00.000Z",
  finishedAt: "2026-07-10T00:00:01.000Z",
  summary: "failed",
  nodeRuns: [
    {
      nodeId: "script-1",
      type: "script",
      status: "failed",
      startedAt: "2026-07-10T00:00:00.000Z",
      finishedAt: "2026-07-10T00:00:01.000Z",
      summary: "script failed",
      artifacts: [],
      exitCode: 1,
      stdout: "x".repeat(TASK_BUILDER_RESULT_MAX_CHARS + 100),
      stderr: "boom",
    },
  ],
};

describe("Task Builder test run result", () => {
  it("返回 run 与节点摘要", () => {
    const summary = summarizeBuilderRun(record);
    expect(summary.runId).toBe("run-1");
    expect(summary.status).toBe("failed");
    expect(summary.nodes).toEqual([
      expect.objectContaining({
        nodeId: "script-1",
        status: "failed",
        exitCode: 1,
      }),
    ]);
  });

  it("节点详情按统一上限裁剪", () => {
    const detail = builderRunDetail(record, "script-1");
    const nodes = detail.nodes as Array<{ stdout: string }>;
    expect(nodes).toHaveLength(1);
    expect(nodes[0].stdout.length).toBe(TASK_BUILDER_RESULT_MAX_CHARS);
    expect(nodes[0].stdout.endsWith("…")).toBe(true);
  });

  it("按未知节点筛选时返回空列表", () => {
    const detail = builderRunDetail(record, "missing-node");
    expect(detail.nodes).toEqual([]);
  });
});
