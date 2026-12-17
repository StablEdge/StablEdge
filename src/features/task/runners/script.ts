/**
 * script 节点 runner：调 `CMD.TASK_NODE_EXEC_SCRIPT`（设计 §8）。
 *
 * 执行本体全部在 Rust（security::exec 单一网关：解释器 / CWD / env 白名
 * 单 / 超时 / 截断 / redaction），本 runner 只做编排：取运行上下文 →
 * invoke → 登记节点结果 → 超时转节点超时、非零退出码转执行失败。
 *
 * 超时时宿主仍返回结果（带超时前的部分输出，`outcome.reason=timeout`），先登记再抛
 * `NodeRuntimeTimeoutError`，引擎据此记成 timeout 而不是「退出码 -1」。
 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../types/workflow";
import { tTasks } from "../../../i18n/t";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { SHELL_END_REASON } from "../../../generated/ipc_constants";
import type { ExecContext } from "../../flow/engine/types";
import { NodeRuntimeTimeoutError } from "../../graph-nodes/runtime/nodeRuntime";
import { getTaskRunContext, recordNodeExecResult } from "./runContext";

/** 抛错信息里 stderr 片段的字符上限（完整输出在节点结果里）。 */
const STDERR_SNIPPET_MAX = 400;

export async function execScript(
  node: Node<WorkflowNodeData>,
  _inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const { taskId, runId } = getTaskRunContext();

  ctx.updateProgress(node.id, 10);
  const result = await invokeCmd(CMD.TASK_NODE_EXEC_SCRIPT, {
    taskId,
    runId,
    nodeId: node.id,
  });
  recordNodeExecResult(node.id, result);
  ctx.updateProgress(node.id, 90);

  if (result.outcome?.reason === SHELL_END_REASON.TIMEOUT) {
    throw new NodeRuntimeTimeoutError((result.outcome.wait_secs ?? 0) * 1000, "node");
  }
  if (result.exitCode !== 0) {
    const snippet = (result.stderr || result.stdout).trim().slice(0, STDERR_SNIPPET_MAX);
    const head = tTasks("runner.scriptExit", { code: result.exitCode });
    throw new Error(`${head}${snippet ? `: ${snippet}` : ""}`);
  }

  ctx.log(
    node.id,
    "info",
    `${tTasks("runner.scriptDone")} (${(result.durationMs / 1000).toFixed(1)}s)`,
  );
  return {
    trigger: true,
    stdout: result.stdout,
    exitCode: result.exitCode,
    truncated: result.truncated,
  };
}
