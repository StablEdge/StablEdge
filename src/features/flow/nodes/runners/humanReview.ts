/**
 * P7-3 抽出：human_review runner（人工审批）。
 *
 * runner 把节点状态置为 `waiting_approval` 并 await 一个外部 resolver；
 * UI 侧通过 `resolveHumanReview(nodeId, approved)` 决定继续 / 终止。
 * resolver 表是模块级单例，跟旧实现一致。
 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import type { ExecContext } from "../../engine/types";

const _pendingReviews = new Map<string, { resolve: (approved: boolean) => void }>();

export function resolveHumanReview(nodeId: string, approved: boolean) {
  const pending = _pendingReviews.get(nodeId);
  if (pending) {
    pending.resolve(approved);
    _pendingReviews.delete(nodeId);
  }
}

export async function execHumanReview(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  ctx.updateStatus(node.id, "waiting_approval", { inputData: inputs });
  ctx.log(node.id, "info", "等待人工审核…");

  const approved = await new Promise<boolean>((resolve) => {
    _pendingReviews.set(node.id, { resolve });
  });

  if (!approved) {
    throw new Error("人工审核: 已终止工作流");
  }

  ctx.log(node.id, "info", "已确认，继续执行");
  return { output: inputs.input ?? inputs };
}
