import type { Edge, Node } from "@xyflow/react";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../../types/workflow";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { TASK_BUILDER_RESULT_MAX_CHARS } from "../constants";
import type { TaskRunTrace } from "../observability/runTrace";
import { runTaskNow } from "../runTask";
import { useTaskGraphStore } from "../taskGraphStore";
import type { TaskDefinition, TaskNodeRun, TaskRunRecord } from "../types";

const truncate = (value: string | null | undefined): string | null => {
  if (!value) return value ?? null;
  return value.length <= TASK_BUILDER_RESULT_MAX_CHARS
    ? value
    : `${value.slice(0, TASK_BUILDER_RESULT_MAX_CHARS - 1)}…`;
};

const summarizeNode = (node: TaskNodeRun): Record<string, unknown> => ({
  nodeId: node.nodeId,
  type: node.type,
  status: node.status,
  summary: truncate(node.summary),
  exitCode: node.exitCode,
  error: node.status === "failed" ? truncate(node.summary) : null,
});

interface BuilderTestRunOptions {
  startInputs?: Record<string, unknown>;
  onNodeStatus?: (nodeId: string, status: string, extra?: Partial<WorkflowNodeData>) => void;
  onTrace?: (trace: TaskRunTrace) => void;
}

export async function runBuilderTaskTest(
  nodes: Node<WorkflowNodeData>[],
  edges: Edge<WorkflowEdgeData>[],
  opts?: BuilderTestRunOptions,
): Promise<TaskRunRecord> {
  const definition = await useTaskGraphStore.getState().saveEditorForTest(nodes, edges);
  return runSavedTaskTest(definition, opts);
}

/** 对已落盘的 definition 试运行并保存运行记录（对话页任务档无画布，自行落盘）。 */
export async function runSavedTaskTest(
  definition: TaskDefinition,
  opts?: BuilderTestRunOptions,
): Promise<TaskRunRecord> {
  const record = await runTaskNow(definition, {
    trigger: "manual",
    startInputs: opts?.startInputs,
    onNodeStatus: opts?.onNodeStatus,
    onTrace: opts?.onTrace,
  });
  await invokeCmd(CMD.TASK_RUN_SAVE, {
    record,
    scopeToken: requireAccountScopeToken(),
  });
  return record;
}

export function summarizeBuilderRun(record: TaskRunRecord): Record<string, unknown> {
  const nodeRuns = record.nodeRuns ?? [];
  return {
    runId: record.runId,
    taskId: record.taskId,
    status: record.status,
    summary: truncate(record.summary),
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    nodes: nodeRuns.map(summarizeNode),
  };
}

export function builderRunDetail(record: TaskRunRecord, nodeId?: string): Record<string, unknown> {
  const nodeRuns = record.nodeRuns ?? [];
  const runs = nodeId ? nodeRuns.filter((node) => node.nodeId === nodeId) : nodeRuns;
  return {
    runId: record.runId,
    status: record.status,
    nodes: runs.map((node) => ({
      ...summarizeNode(node),
      stdout: truncate(node.stdout),
      stderr: truncate(node.stderr),
      artifacts: node.artifacts,
      truncated: node.truncated,
    })),
  };
}
