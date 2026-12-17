/**
 * P7-3 抽出：code runner（JavaScript / Python）。
 *
 * 两种语言都经宿主命令 `CMD.CODE_NODE_RUN` 执行，前端只发请求、显示结果：
 * - Python（Q315）：宿主拉起 code-worker 子进程，打包形态同样可用；
 * - JavaScript（Q-265 甲）：宿主用随包 node 执行，和纯终端的任务引擎走同一条路径；片段写法不变
 *   （函数体，`input` 是节点输入，`return` 的值是输出）。
 * 这是本人点运行，不受外部任务执行封顶约束。失败以宿主错误码 `CODE_RUN_*` 抛出。
 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";
import type { ExecContext } from "../../engine/types";
import type { JsonValue } from "../../../../generated/commands";

/** 与宿主 `security::code_run::LANGUAGE_PYTHON` / `LANGUAGE_JAVASCRIPT` 同值。 */
const LANGUAGE_PYTHON = "python";
const LANGUAGE_JAVASCRIPT = "javascript";

async function runOnHost(language: string, code: string, input: unknown): Promise<unknown> {
  return invokeCmd(CMD.CODE_NODE_RUN, {
    language,
    code,
    // 节点输入本来就是 JSON（上游节点输出），宿主按 `serde_json::Value` 接收。
    input: (input ?? null) as JsonValue,
  });
}

export async function execCode(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const cfg = node.data.config;
  const lang = String(cfg.language ?? LANGUAGE_JAVASCRIPT);
  const code = String(cfg.code ?? "");
  const input = inputs.input ?? inputs;

  if (!code.trim()) throw new Error("代码为空");

  const isPython = lang === LANGUAGE_PYTHON;
  ctx.log(node.id, "info", `执行 ${isPython ? "Python" : "JavaScript"} 代码…`);
  ctx.updateProgress(node.id, 20);

  let result: unknown;
  try {
    result = await runOnHost(isPython ? LANGUAGE_PYTHON : LANGUAGE_JAVASCRIPT, code, input);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`代码执行失败: ${msg}`, { cause: err });
  }

  ctx.updateProgress(node.id, 90);
  return { output: result };
}
