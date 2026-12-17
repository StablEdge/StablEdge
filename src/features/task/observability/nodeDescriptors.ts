/**
 * 轨迹步骤的节点描述表：把画布节点（含容器子图里的节点）压成
 * `nodeId → { nodeType, label }`，让运行面板不必再回查图结构。
 *
 * 子图节点必须一起收进来——`runSubflow` 把它们的 id 加了 `containerId/pass/`
 * 前缀，轨迹收集器去掉前缀后要能查到真实类型与显示名。
 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../types/workflow";
import { taskNodeLabel } from "../graphAdapter";
import type { NodeDescriptor } from "./runTrace";

interface SubgraphLike {
  nodes?: { id?: unknown; type?: unknown }[];
}

function collectSubgraph(config: Record<string, unknown>, into: Map<string, NodeDescriptor>) {
  const subgraph = config.subgraph as SubgraphLike | undefined;
  if (!subgraph || !Array.isArray(subgraph.nodes)) return;
  for (const child of subgraph.nodes) {
    if (typeof child.id !== "string" || typeof child.type !== "string") continue;
    into.set(child.id, { nodeType: child.type, label: taskNodeLabel(child.type) });
  }
}

export function buildNodeDescriptors(
  nodes: Node<WorkflowNodeData>[],
): (nodeId: string) => NodeDescriptor | undefined {
  const byId = new Map<string, NodeDescriptor>();
  for (const node of nodes) {
    byId.set(node.id, { nodeType: node.data.nodeType, label: node.data.label });
    collectSubgraph(node.data.config, byId);
  }
  return (nodeId: string) => byId.get(nodeId);
}
