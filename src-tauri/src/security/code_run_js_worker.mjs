// 代码节点 JavaScript worker（Q-265 甲）：宿主 `security::code_run_js` 用随包 node 以
// `--input-type=module -e <本文件内容>` 拉起，源码经 `include_str!` 编进宿主。
//
// 协议与 `python/app/api/code_worker.py` 一致：stdin 读一个 JSON `{nonce, code, input}`；
// 结果写成 stdout 上以 nonce 开头的一行 `{ok, output, stdout}` 或 `{ok: false, error}`。
// 片段写法与图形版原来的前端执行一致：函数体，`input` 是节点输入，`return` 的值就是输出。
// `console.log/info/debug` 收进 `stdout` 字段（没有返回值时宿主拿它当输出），不混进结果行。

import { stdin, stdout } from "node:process";
import { format } from "node:util";

const chunks = [];
for await (const chunk of stdin) chunks.push(chunk);
const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));

const printed = [];
const capture = (...args) => {
  printed.push(format(...args));
};
console.log = capture;
console.info = capture;
console.debug = capture;

function encode(result) {
  try {
    return JSON.stringify(result);
  } catch (error) {
    return JSON.stringify({ ok: false, error: `output is not JSON serializable: ${error.message}` });
  }
}

let result;
try {
  const snippet = new Function(
    "input",
    `"use strict"; return (async function(input) { ${request.code} })(input);`,
  );
  const value = await snippet(request.input ?? null);
  result = { ok: true, output: value === undefined ? null : value, stdout: printed.join("\n") };
} catch (error) {
  result = {
    ok: false,
    error: error instanceof Error ? (error.stack ?? error.message) : String(error),
  };
}

// 前置换行：片段自己 `process.stdout.write` 没换行时，结果行仍独占一行。
stdout.write(`\n${request.nonce}${encode(result)}\n`, () => process.exit(0));
