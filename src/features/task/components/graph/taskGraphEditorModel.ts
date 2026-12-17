import type { Connection, Edge, Node } from "@xyflow/react";

import type {
  PortDefinition,
  WorkflowEdgeData,
  WorkflowNodeData,
} from "../../../../types/workflow";
import {
  canConnect,
  inferEdgeDataType,
  wouldCreateCycle,
} from "../../../flow/canvas/connectionRules";
import { flowToTaskGraph } from "../../graphAdapter";
import { getTaskEffectiveOutputs, getTaskNodeTypeDef } from "../../nodeRegistry";

export interface ParentTaskCanvas {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
  containerId: string;
  label: string;
}

export function isProtectedTaskNode(node: Node<WorkflowNodeData>): boolean {
  return node.data.nodeType === "start" || node.data.nodeType === "end";
}

/** 按节点 id + 手柄 id 取端口定义：输出口按当前 config 算（start 的动态字段口），输入口取静态定义。 */
export function findTaskPort(
  nodes: readonly Node<WorkflowNodeData>[],
  nodeId: string | null,
  handle: string | null | undefined,
  dir: "in" | "out",
): PortDefinition | undefined {
  const node = nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return undefined;
  const ports: PortDefinition[] =
    dir === "out"
      ? getTaskEffectiveOutputs(node.data.nodeType, node.data.config)
      : (getTaskNodeTypeDef(node.data.nodeType)?.inputs ?? []);
  return ports.find((port) => port.id === handle);
}

/** 画布连线合法性：类型可赋值且不成环（手动连线与拖线选节点补边共用）。 */
export function isTaskConnectionAllowed(
  connection: Pick<Connection, "source" | "target">,
  sourcePort: PortDefinition | undefined,
  targetPort: PortDefinition | undefined,
  edges: Edge[],
): boolean {
  if (!canConnect(sourcePort, targetPort)) return false;
  return !wouldCreateCycle(connection.source, connection.target, edges);
}

export function buildTaskConnectionEdge(
  connection: Connection,
  sourcePort: PortDefinition | undefined,
): Edge<WorkflowEdgeData> {
  return {
    id: `${connection.source}:${connection.sourceHandle}->${connection.target}:${connection.targetHandle}`,
    type: "dataFlowEdge",
    source: connection.source!,
    sourceHandle: connection.sourceHandle,
    target: connection.target!,
    targetHandle: connection.targetHandle,
    data: {
      sourcePort: connection.sourceHandle ?? "trigger",
      targetPort: connection.targetHandle ?? "trigger",
      dataType: inferEdgeDataType(sourcePort),
      isCycleEdge: false,
    },
  };
}

export function replaceTaskEdge(
  edges: Edge<WorkflowEdgeData>[],
  edge: Edge<WorkflowEdgeData>,
): Edge<WorkflowEdgeData>[] {
  return [...edges.filter((current) => current.id !== edge.id), edge];
}

export function patchTaskNodeConfig(
  nodes: Node<WorkflowNodeData>[],
  nodeId: string,
  patch: Record<string, unknown>,
): Node<WorkflowNodeData>[] {
  return nodes.map((node) =>
    node.id === nodeId
      ? { ...node, data: { ...node.data, config: { ...node.data.config, ...patch } } }
      : node,
  );
}

export function commitTaskSubgraph(
  parentCanvas: ParentTaskCanvas,
  childNodes: Node<WorkflowNodeData>[],
  childEdges: Edge<WorkflowEdgeData>[],
): { nodes: Node<WorkflowNodeData>[]; edges: Edge<WorkflowEdgeData>[] } {
  const subgraph = flowToTaskGraph(childNodes, childEdges);
  return {
    nodes: parentCanvas.nodes.map((node) =>
      node.id === parentCanvas.containerId
        ? {
            ...node,
            data: {
              ...node.data,
              config: { ...node.data.config, subgraph },
            },
          }
        : node,
    ),
    edges: parentCanvas.edges,
  };
}
