/**
 * 任务单次运行编排（前端驱动，设计 §6.1 执行链）：
 * 定义 → 图适配 → `executeFlow`（注入任务域 runner 表）→ 组装
 * `TaskRunRecord`。持久化（`task_run_save`）由调用方 `taskStore` 负责，
 * 本模块纯编排、不碰 store。
 *
 * 手动运行不传 opts（新生成 runId、trigger=manual）；调度触发
 * （`TASK_DUE`）复用宿主预创建的 `queued` run 的 runId 并标记
 * trigger=schedule，终态记录覆盖写同一 runId（设计 §7 触发链）。
 */
import type { NodeRunRecord } from "../graph-nodes/runtime/nodeRuntime";
import { runGraph } from "../graph-nodes/runtime/runGraph";
import {
  MEDIA_BACKEND_NOT_CONFIGURED,
  TASK_SCHEMA_VERSION,
  taskGraphHasBlockedNodes,
} from "./constants";
import { taskGraphToFlow } from "./graphAdapter";
import { makeRunId } from "./utils";
import { TASK_NODE_EXECUTORS, execPassthrough } from "./runners";
import { getTaskNodeTypeDef } from "./nodeRegistry";
import type { StartFieldDef, WorkflowNodeData } from "../../types/workflow";
import type { FlowCancelReason } from "../flow/engine/types";
import { getAgentNodeResult, getNodeExecResult, setTaskRunContext } from "./runners/runContext";
import { buildNodeDescriptors } from "./observability/nodeDescriptors";
import {
  createRunTraceCollector,
  type TaskRunStep,
  type TaskRunTrace,
} from "./observability/runTrace";
import {
  persistLogsJson,
  persistOutputsPreview,
  STEP_STATUS_TO_RUN_STATUS,
} from "./observability/runTraceFormat";
import type { TaskDefinition, TaskNodeRun, TaskRunRecord, TaskTrigger } from "./types";
import { tTasks } from "../../i18n/t";

export function getTaskStartFields(def: TaskDefinition): StartFieldDef[] {
  const start = def.graph.nodes.find((node) => node.type === "start");
  if (!start || start.type !== "start") return [];
  return (start.config?.fields ?? []).map((field) => ({
    id: field.id,
    label: field.label,
    type: field.type,
    required: field.required ?? false,
    defaultValue: field.defaultValue ?? null,
    placeholder: field.placeholder ?? undefined,
    options: field.options ?? undefined,
    maxLength: field.maxLength ?? undefined,
  }));
}

export async function runTaskNow(
  def: TaskDefinition,
  opts?: {
    runId?: string;
    trigger?: TaskTrigger;
    startInputs?: Record<string, unknown>;
    cancelled?: () => boolean;
    /** 取消原因（用户取消 / 应用退出或切换账号），写进日志；缺省按用户取消。 */
    cancelReason?: () => FlowCancelReason;
    onNodeStatus?: (nodeId: string, status: string, extra?: Partial<WorkflowNodeData>) => void;
    /** 运行轨迹实时回调（编辑器测试运行侧栏跟随）。 */
    onTrace?: (trace: TaskRunTrace) => void;
  },
): Promise<TaskRunRecord> {
  const runId = opts?.runId ?? makeRunId();
  const trigger: TaskTrigger = opts?.trigger ?? "manual";
  const startedAt = new Date().toISOString();

  if (taskGraphHasBlockedNodes(def.graph.nodes)) {
    return {
      schemaVersion: TASK_SCHEMA_VERSION,
      runId,
      taskId: def.id,
      trigger,
      status: "failed",
      startedAt,
      finishedAt: new Date().toISOString(),
      summary: `[${MEDIA_BACKEND_NOT_CONFIGURED}] ${tTasks("runner.mediaNodeBlocked")}`,
      nodeRuns: [],
      logs: null,
    };
  }

  setTaskRunContext({ taskId: def.id, runId });

  const { nodes, edges } = taskGraphToFlow(def.graph);
  const runtimeRecords = new Map<string, NodeRunRecord>();
  // 轨迹收集器由本函数持有：编辑器测试跑、列表页手动跑、调度触发都经过这里，
  // 所以三条路径拿到的是同一份「按执行顺序」的步骤与日志。
  const trace = createRunTraceCollector({
    describe: buildNodeDescriptors(nodes),
    onChange: opts?.onTrace,
  });

  const updateStatus = (nodeId: string, status: string, extra?: Partial<WorkflowNodeData>) => {
    opts?.onNodeStatus?.(nodeId, status, extra);
    trace.onNodeStatus(nodeId, status, extra);
  };

  const graphResult = await runGraph(
    "task",
    nodes,
    edges,
    opts?.cancelled ?? (() => false),
    updateStatus,
    (nodeId, progress) => opts?.onNodeStatus?.(nodeId, "running", { progress }),
    trace.onLog,
    {
      executors: TASK_NODE_EXECUTORS,
      fallback: execPassthrough,
      maxExecutionsOf: (nodeType) => getTaskNodeTypeDef(nodeType)?.maxExecutions,
      onNodeRecord: (record) => runtimeRecords.set(record.nodeId, record),
    },
    { startInputs: opts?.startInputs ?? {}, cancelReason: opts?.cancelReason },
  );

  trace.finalize(
    graphResult.cancelled ? "cancelled" : "error",
    graphResult.cancelled ? null : tTasks("engine.stepUnfinished"),
  );
  const snapshot = trace.snapshot();
  const nodeRuns = assembleNodeRuns(snapshot.steps, runtimeRecords);
  let firstError: string | null = null;
  let lastAgentSummary: string | null = null;
  for (const run of nodeRuns) {
    if (run.status === "failed" && run.summary && !firstError) firstError = run.summary;
    const agent = getAgentNodeResult(run.nodeId);
    if (agent?.summary) lastAgentSummary = agent.summary;
  }

  const timedOut = nodeRuns.some((r) => r.status === "timeout");
  const cancelled = graphResult.cancelled || nodeRuns.some((r) => r.status === "cancelled");
  const failed = nodeRuns.some((r) => r.status === "failed");
  return {
    schemaVersion: TASK_SCHEMA_VERSION,
    runId,
    taskId: def.id,
    trigger,
    status: timedOut ? "timeout" : cancelled ? "cancelled" : failed ? "failed" : "succeeded",
    startedAt,
    finishedAt: new Date().toISOString(),
    summary: firstError ?? lastAgentSummary ?? undefined,
    nodeRuns,
    logs: persistLogsJson(snapshot.logs),
  };
}

function innerNodeId(nodeId: string): string {
  const cut = nodeId.lastIndexOf("/");
  return cut < 0 ? nodeId : nodeId.slice(cut + 1);
}

function isoFromEpoch(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function assembleNodeRuns(
  steps: TaskRunStep[],
  runtimeRecords: Map<string, NodeRunRecord>,
): TaskNodeRun[] {
  return [...steps]
    .sort((a, b) => a.seq - b.seq)
    .map((step) => {
      const inner = innerNodeId(step.nodeId);
      const exec = getNodeExecResult(step.nodeId) ?? getNodeExecResult(inner);
      const agent = getAgentNodeResult(step.nodeId) ?? getAgentNodeResult(inner);
      const runtime = runtimeRecords.get(step.nodeId) ?? runtimeRecords.get(inner);
      return {
        nodeId: step.nodeId,
        type: step.nodeType || inner,
        status: STEP_STATUS_TO_RUN_STATUS[step.status],
        startedAt: new Date(step.startedAt).toISOString(),
        finishedAt: isoFromEpoch(step.finishedAt),
        threadRef: agent?.threadRef ?? null,
        summary: step.error ?? agent?.summary ?? undefined,
        artifacts:
          agent?.artifacts ??
          runtime?.artifacts.map((artifact) => ({
            fileName: artifact.name ?? artifact.uri.split(/[\\/]/).pop() ?? "artifact",
            storedPath: artifact.uri,
            kind: artifact.kind,
            ...(artifact.mediaType ? { metadata: { mediaType: artifact.mediaType } } : {}),
          })) ??
          [],
        exitCode: exec ? (exec.outcome ? exec.outcome.code : exec.exitCode) : null,
        stdout: exec?.stdout ?? null,
        stderr: exec?.stderr ?? null,
        truncated: exec?.truncated ?? null,
        seq: step.seq,
        durationMs: step.durationMs,
        outputsPreview: persistOutputsPreview(step.outputs),
      };
    });
}
