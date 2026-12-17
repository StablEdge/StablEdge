import type { Edge, Node } from "@xyflow/react";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../../types/workflow";
import { executeFlow, type FlowRunHooks, type FlowRunOptions } from "../../flow/engine/runEngine";
import type { ExecLog, FlowExecutionResult } from "../../flow/engine/types";

export function runGraph(
  container: "flow" | "task",
  nodes: Node<WorkflowNodeData>[],
  edges: Edge<WorkflowEdgeData>[],
  cancelled: () => boolean,
  updateStatus: (nodeId: string, status: string, extra?: Partial<WorkflowNodeData>) => void,
  updateProgress: (nodeId: string, pct: number) => void,
  log: ExecLog,
  hooks: Omit<FlowRunHooks, "container">,
  options?: FlowRunOptions,
): Promise<FlowExecutionResult> {
  return executeFlow(
    nodes,
    edges,
    cancelled,
    updateStatus,
    updateProgress,
    log,
    { ...hooks, container },
    options,
  );
}
