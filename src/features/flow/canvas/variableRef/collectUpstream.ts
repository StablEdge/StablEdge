import type { Edge, Node } from "@xyflow/react";
import type { DataType, PortDefinition, WorkflowNodeData } from "../../../../types/workflow";

export interface VariableRefOption {
  nodeId: string;
  nodeLabel: string;
  portId: string;
  portLabel: string;
  dataType: DataType;
  ref: string;
}

export type EffectiveOutputsResolver = (
  nodeType: string,
  config: Record<string, unknown>,
) => PortDefinition[];

function appendNodeOutputs(
  options: VariableRefOption[],
  node: Node<WorkflowNodeData>,
  getEffectiveOutputs: EffectiveOutputsResolver,
) {
  for (const port of getEffectiveOutputs(node.data.nodeType, node.data.config)) {
    if (port.dataType === "trigger") continue;
    options.push({
      nodeId: node.id,
      nodeLabel: node.data.label,
      portId: port.id,
      portLabel: port.label,
      dataType: port.dataType,
      ref: `{{${node.id}.${port.id}}}`,
    });
  }
}

/**
 * 枚举当前节点可引用的变量：按边 BFS 回溯全部上游节点，并额外加入
 * 当前作用域内的 start 节点动态字段。结果只描述引用，不依赖任一画布 store。
 */
export function collectUpstreamVariables(
  nodeId: string,
  nodes: Node<WorkflowNodeData>[],
  edges: Edge[],
  getEffectiveOutputs: EffectiveOutputsResolver,
): VariableRefOption[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    const sources = incoming.get(edge.target) ?? [];
    sources.push(edge.source);
    incoming.set(edge.target, sources);
  }

  const visited = new Set<string>();
  const queue = [...(incoming.get(nodeId) ?? [])];
  const options: VariableRefOption[] = [];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    if (visited.has(currentId)) continue;
    visited.add(currentId);

    const node = byId.get(currentId);
    if (!node) continue;
    appendNodeOutputs(options, node, getEffectiveOutputs);

    for (const sourceId of incoming.get(currentId) ?? []) {
      if (!visited.has(sourceId)) queue.push(sourceId);
    }
  }

  for (const node of nodes) {
    if (node.data.nodeType !== "start" || node.id === nodeId || visited.has(node.id)) continue;
    appendNodeOutputs(options, node, getEffectiveOutputs);
  }

  return options;
}
