/**
 * 未登记节点类型的 fallback runner：透传 inputs + trigger=true。
 *
 * 媒体生成节点不走这里：任务域把 `image_gen` / `video_gen` 显式登记为
 * `execMediaBlocked`，运行前 preflight 也会整图拒绝。
 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";

export async function execPassthrough(
  _node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return { ...inputs, trigger: true };
}
