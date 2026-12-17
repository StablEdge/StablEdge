/**
 * 测试用：宿主命令 `code_node_run` 的替身（只给 `*.test.ts` 用）。
 *
 * Q-265 甲（909f148be）起图形版 JS 代码节点也经宿主随包 node 执行，前端只发请求。模板测试要验证
 * 取值片段本身的行为，这里按宿主口径把片段当函数体跑（`input` 是节点输入，`return` 的值是输出），
 * 输出过一遍 JSON；片段抛错时同宿主报 `CODE_RUN_SNIPPET_ERROR`。
 */
import { CMD } from "../../../platform/commands";

const SNIPPET_ERROR_CODE = "CODE_RUN_SNIPPET_ERROR";

export async function runSnippetLikeHost(
  cmd: string,
  args: { code: string; input: unknown },
): Promise<unknown> {
  if (cmd !== CMD.CODE_NODE_RUN) throw new Error(`unexpected ${cmd}`);
  const body = new Function(
    "input",
    `"use strict"; return (async function(input) { ${args.code} })(input);`,
  );
  try {
    return JSON.parse(JSON.stringify((await body(args.input)) ?? null));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${SNIPPET_ERROR_CODE}: ${message}`, { cause: error });
  }
}
