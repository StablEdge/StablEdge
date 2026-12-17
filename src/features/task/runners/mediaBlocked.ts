import type { Node } from "@xyflow/react";
import { tTasks } from "../../../i18n/t";
import type { WorkflowNodeData } from "../../../types/workflow";
import type { ExecContext } from "../../flow/engine/types";
import { MEDIA_BACKEND_NOT_CONFIGURED } from "../constants";

/**
 * 防御性 runner。正常运行入口会在整图 preflight 阶段拒绝媒体生成节点；
 * 若有调用方绕过 preflight，这里仍明确失败，绝不 passthrough 或调用旧 VIDEO API。
 */
export async function execMediaBlocked(
  node: Node<WorkflowNodeData>,
  _inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<never> {
  const message = `[${MEDIA_BACKEND_NOT_CONFIGURED}] ${tTasks("runner.mediaNodeBlocked")}`;
  ctx.log(node.id, "error", message);
  throw new Error(message);
}
