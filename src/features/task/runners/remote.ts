/**
 * remote 节点 runner：把文本发到远端控制已放行会话。
 *
 * 失败会让节点失败（和 notify 的 best-effort 不同）——这条边的意义就是把
 * 数据送出去，静默跳过会让定时任务假成功。
 */
import type { Node } from "@xyflow/react";
import { sendChannelText } from "../../../api/channel";
import type { WorkflowNodeData } from "../../../types/workflow";
import { tTasks } from "../../../i18n/t";
import { resolveConfigString } from "../../flow/engine/inputResolver";
import type { ExecContext } from "../../flow/engine/types";
import type { RemoteRunnerConfig } from "../nodeConfigTypes";

function payloadText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export async function execRemote(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const cfg = node.data.config as RemoteRunnerConfig;
  const provider = (cfg.provider ?? "").trim();
  const accountId = (cfg.accountId ?? "").trim();
  const peerId = (cfg.peerId ?? "").trim();
  const text =
    resolveConfigString(cfg.body ?? "", ctx.outputs).trim() || payloadText(inputs.input).trim();

  if (!provider || !accountId || !peerId) {
    throw new Error(tTasks("runner.remoteNotConfigured"));
  }
  if (!text) {
    throw new Error(tTasks("runner.remoteEmpty"));
  }

  await sendChannelText(provider, accountId, peerId, text);
  ctx.log(node.id, "info", tTasks("runner.remoteSent"));
  return { trigger: true };
}
