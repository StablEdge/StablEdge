/** delay 节点 runner：等待 delay_sec 秒后透传 data。 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { sleep } from "../../engine/types";

export async function execDelay(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const sec = Number(node.data.config.delay_sec ?? 5);
  await sleep(sec * 1000);
  return { ...inputs, data: inputs.data };
}
