import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Node } from "@xyflow/react";
import type { TaskNodeExecResult } from "../../../generated/commands";
import type { WorkflowNodeData } from "../../../types/workflow";
import type { ExecContext } from "../../flow/engine/types";
import { NodeRuntimeTimeoutError } from "../../graph-nodes/runtime/nodeRuntime";
import { getNodeExecResult, setTaskRunContext } from "./runContext";
import { execScript } from "./script";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

vi.mock("../../../i18n/t", () => ({
  tTasks: (key: string, opts?: { code?: number }) =>
    opts?.code === undefined ? key : `${key}:${opts.code}`,
}));

const node = { id: "script_1", position: { x: 0, y: 0 }, data: {} } as Node<WorkflowNodeData>;

function ctx(): ExecContext {
  return {
    outputs: new Map(),
    cancelled: () => false,
    updateStatus: () => undefined,
    updateProgress: () => undefined,
    log: vi.fn(),
  };
}

function result(patch: Partial<TaskNodeExecResult>): TaskNodeExecResult {
  return {
    exitCode: 0,
    stdout: "ok\n",
    stderr: "",
    truncated: false,
    durationMs: 1200,
    outcome: { reason: "exited", code: 0, code_source: "process", suspected_failure: false },
    ...patch,
  };
}

describe("execScript", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    setTaskRunContext({ taskId: "task-1", runId: "run-1" });
  });

  it("returns the output of a script that exits 0", async () => {
    invokeCmd.mockResolvedValue(result({}));
    await expect(execScript(node, {}, ctx())).resolves.toEqual({
      trigger: true,
      stdout: "ok\n",
      exitCode: 0,
      truncated: false,
    });
    expect(invokeCmd).toHaveBeenCalledWith("task_node_exec_script", {
      taskId: "task-1",
      runId: "run-1",
      nodeId: "script_1",
    });
  });

  it("fails with the exit code and keeps the full result", async () => {
    const failed = result({
      exitCode: 2,
      stderr: "boom\n",
      outcome: { reason: "exited", code: 2, code_source: "process", suspected_failure: false },
    });
    invokeCmd.mockResolvedValue(failed);
    await expect(execScript(node, {}, ctx())).rejects.toThrow("runner.scriptExit:2: boom");
    expect(getNodeExecResult("script_1")).toEqual(failed);
  });

  it("turns a host timeout into a node timeout and keeps the partial output", async () => {
    const timedOut = result({
      exitCode: -1,
      stdout: "step 1 ok\n",
      durationMs: 30_000,
      outcome: {
        reason: "timeout",
        code: null,
        code_source: "unavailable",
        wait_secs: 30,
        suspected_failure: false,
      },
    });
    invokeCmd.mockResolvedValue(timedOut);
    const error = await execScript(node, {}, ctx()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NodeRuntimeTimeoutError);
    expect((error as NodeRuntimeTimeoutError).limitMs).toBe(30_000);
    expect((error as NodeRuntimeTimeoutError).layer).toBe("node");
    expect(getNodeExecResult("script_1")?.stdout).toBe("step 1 ok\n");
  });
});
