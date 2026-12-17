/**
 * Flow 通用图执行引擎的共享类型 / 常量。
 *
 * `ExecContext` 是单次 flow 执行期内传给所有 node runner 的上下文，
 * 不暴露任何 React state，更新通过 `updateStatus` / `updateProgress` /
 * `log` 三个回调回到调用方（场景域 store）。
 *
 * 本文件不含任何场景语义（媒体归档钩子见 `runEngine.ts` 的
 * `FlowRunOptions.postNode`，由场景域注入）。
 */
import type { Edge, Node } from "@xyflow/react";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../../types/workflow";

export type ExecLog = (nodeId: string, level: "info" | "warn" | "error", msg: string) => void;

/**
 * 整次运行被取消的原因：用户取消任务，或应用自己收尾（退出、切换账号）。
 * 只用于日志和告诉宿主为什么中止，不改变取消本身的行为。
 */
export type FlowCancelReason = "task_cancel" | "app_exit";

export interface ExecContext {
  outputs: Map<string, Record<string, unknown>>;
  cancelled: () => boolean;
  /** Per-attempt cancellation/timeout signal supplied by the shared Node Runtime. */
  signal?: AbortSignal;
  updateStatus: (nodeId: string, status: string, extra?: Partial<WorkflowNodeData>) => void;
  updateProgress: (nodeId: string, pct: number) => void;
  log: ExecLog;
  startInputs?: Record<string, unknown>;
  runSubflow?: (
    nodes: Node<WorkflowNodeData>[],
    edges: Edge<WorkflowEdgeData>[],
    options: { startInputs: Record<string, unknown>; scope: string },
  ) => Promise<FlowExecutionResult>;
}

export interface FlowExecutionResult {
  outputs: Map<string, Record<string, unknown>>;
  failedNodeId?: string;
  cancelled: boolean;
}

export type NodeExecutor = (
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  ctx: ExecContext,
) => Promise<Record<string, unknown>>;

/** 通用工具：promise 形式的 sleep。 */
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
