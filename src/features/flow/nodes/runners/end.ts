/** end 节点 runner：收拢 result 输入（缺省透传全部 inputs）。 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";

export async function execEnd(
  _node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return { result: inputs.result ?? inputs };
}
