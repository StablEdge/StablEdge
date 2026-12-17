/**
 * 任务运行轨迹收集（运行可观测性阶段一）：把引擎的 `updateStatus` / `log`
 * 两路回调收敛成「按执行顺序的步骤流水 + 日志流」，供编辑器底部运行面板与
 * 运行记录落盘复用。纯数据、无 React 依赖，可直接单测。
 *
 * 步骤序号 `seq` 在节点首次进入 running（或被判定 skipped）时分配，因此就是
 * 真实拓扑执行顺序——这与 `TaskRunRecord.nodeRuns` 过去按图定义顺序遍历的
 * 口径不同，后者看不出谁先谁后。
 *
 * 容器子图（iteration / loop）经 `runEngine` 的 `runSubflow` 会把节点 id 加上
 * `containerId/pass/` 前缀，本模块原样保留全 id 并单独拆出 `scope`，让面板能
 * 缩进展示子步骤。
 */
import type { ExecutionLogEntry, WorkflowNodeData } from "../../../types/workflow";
import type { ExecLog } from "../../flow/engine/types";

export type TaskRunStepStatus =
  | "running"
  | "success"
  | "error"
  | "timeout"
  | "cancelled"
  | "skipped";

export interface TaskRunStep {
  /** 1 起递增的执行序号（首次进入 running / skipped 时分配）。 */
  seq: number;
  /** 引擎视角的完整节点 id，容器子图带 `containerId/pass/` 前缀。 */
  nodeId: string;
  /** 子图作用域（`containerId/pass`），顶层节点为 null。 */
  scope: string | null;
  nodeType: string;
  label: string;
  status: TaskRunStepStatus;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
  error: string | null;
}

export interface TaskRunTrace {
  steps: TaskRunStep[];
  logs: ExecutionLogEntry[];
}

export interface NodeDescriptor {
  nodeType: string;
  label: string;
}

export interface RunTraceCollector {
  /** 直接接引擎的 `updateStatus`（progress 心跳不必接，见下方 running 分支）。 */
  onNodeStatus: (nodeId: string, status: string, extra?: Partial<WorkflowNodeData>) => void;
  onLog: ExecLog;
  snapshot: () => TaskRunTrace;
  /**
   * 运行结束时把仍停在 running 的步骤收尾（例如容器子图里被中止的节点），
   * 避免运行记录里留下永远在跑的步骤。
   */
  finalize: (status: Exclude<TaskRunStepStatus, "running">, error: string | null) => void;
}

/** 日志上限：循环子图可能刷出大量行，只保留最近若干条防止无界增长。 */
export const RUN_TRACE_MAX_LOGS = 2000;

const STEP_STATUSES: ReadonlySet<string> = new Set<TaskRunStepStatus>([
  "running",
  "success",
  "error",
  "timeout",
  "cancelled",
  "skipped",
]);

function asStepStatus(status: string): TaskRunStepStatus | null {
  return STEP_STATUSES.has(status) ? (status as TaskRunStepStatus) : null;
}

function splitScope(nodeId: string): { scope: string | null; innerId: string } {
  const cut = nodeId.lastIndexOf("/");
  if (cut < 0) return { scope: null, innerId: nodeId };
  return { scope: nodeId.slice(0, cut), innerId: nodeId.slice(cut + 1) };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function replaceAt(steps: TaskRunStep[], index: number, step: TaskRunStep): TaskRunStep[] {
  return steps.map((current, i) => (i === index ? step : current));
}

export function createRunTraceCollector(opts?: {
  /** nodeId（子图节点用去掉 scope 的内层 id）→ 类型与显示名。 */
  describe?: (nodeId: string) => NodeDescriptor | undefined;
  now?: () => number;
  /** 每次轨迹变化的回调（面板实时跟随）。 */
  onChange?: (trace: TaskRunTrace) => void;
  maxLogs?: number;
}): RunTraceCollector {
  const now = opts?.now ?? (() => Date.now());
  const maxLogs = opts?.maxLogs ?? RUN_TRACE_MAX_LOGS;
  let steps: TaskRunStep[] = [];
  let logs: ExecutionLogEntry[] = [];
  /** 未收尾步骤在 `steps` 中的下标：progress 心跳与循环重入靠它区分。 */
  const openIndexByNode = new Map<string, number>();

  const snapshot = (): TaskRunTrace => ({ steps: [...steps], logs: [...logs] });
  const emit = () => opts?.onChange?.(snapshot());

  const describeNode = (nodeId: string, scope: string | null, innerId: string): NodeDescriptor => {
    const found =
      opts?.describe?.(innerId) ?? (scope === null ? undefined : opts?.describe?.(nodeId));
    return found ?? { nodeType: "", label: innerId };
  };

  const onNodeStatus = (nodeId: string, status: string, extra?: Partial<WorkflowNodeData>) => {
    const stepStatus = asStepStatus(status);
    if (!stepStatus) return;
    const at = now();
    const openIndex = openIndexByNode.get(nodeId);
    const open = openIndex === undefined ? undefined : steps[openIndex];

    if (stepStatus === "running") {
      // 已有未收尾步骤 = progress 心跳（引擎把进度也报成 running），补输入即可；
      // 没有才是新一轮执行（循环子图会重复进入同一节点）。
      if (open && openIndex !== undefined) {
        const inputs = asRecord(extra?.inputData);
        if (inputs) {
          steps = replaceAt(steps, openIndex, { ...open, inputs });
          emit();
        }
        return;
      }
      const { scope, innerId } = splitScope(nodeId);
      const descriptor = describeNode(nodeId, scope, innerId);
      openIndexByNode.set(nodeId, steps.length);
      steps = [
        ...steps,
        {
          seq: steps.length + 1,
          nodeId,
          scope,
          nodeType: descriptor.nodeType,
          label: descriptor.label,
          status: "running",
          startedAt: at,
          finishedAt: null,
          durationMs: null,
          inputs: asRecord(extra?.inputData) ?? {},
          outputs: {},
          error: null,
        },
      ];
      emit();
      return;
    }

    const outputs = asRecord(extra?.outputData);
    const error = extra?.error ?? null;
    if (open && openIndex !== undefined) {
      openIndexByNode.delete(nodeId);
      steps = replaceAt(steps, openIndex, {
        ...open,
        status: stepStatus,
        finishedAt: at,
        durationMs: extra?.durationMs ?? at - open.startedAt,
        outputs: outputs ?? open.outputs,
        error: error ?? open.error,
      });
      emit();
      return;
    }

    // 没有 running 前置的终态（跳过的节点直接报 skipped）：补一条已收尾步骤。
    const { scope, innerId } = splitScope(nodeId);
    const descriptor = describeNode(nodeId, scope, innerId);
    steps = [
      ...steps,
      {
        seq: steps.length + 1,
        nodeId,
        scope,
        nodeType: descriptor.nodeType,
        label: descriptor.label,
        status: stepStatus,
        startedAt: at,
        finishedAt: at,
        durationMs: extra?.durationMs ?? 0,
        inputs: {},
        outputs: outputs ?? {},
        error,
      },
    ];
    emit();
  };

  const onLog: ExecLog = (nodeId, level, message) => {
    logs =
      logs.length >= maxLogs
        ? [...logs.slice(logs.length - maxLogs + 1), { timestamp: now(), level, nodeId, message }]
        : [...logs, { timestamp: now(), level, nodeId, message }];
    emit();
  };

  const finalize: RunTraceCollector["finalize"] = (status, error) => {
    if (openIndexByNode.size === 0) return;
    const at = now();
    for (const [, index] of openIndexByNode) {
      const open = steps[index];
      if (!open) continue;
      steps = replaceAt(steps, index, {
        ...open,
        status,
        finishedAt: at,
        durationMs: at - open.startedAt,
        error: open.error ?? error,
      });
    }
    openIndexByNode.clear();
    emit();
  };

  return { onNodeStatus, onLog, snapshot, finalize };
}
