// 仓库里不许留合并冲突标记（11-25 ed73a476a 漏过一次）。
//
// 扫所有已跟踪文件的工作区内容（git grep，跳过二进制），行首是 `<<<<<<<`、`|||||||`（diff3 基线段）
// 或 `>>>>>>>`，且后面是空格或行尾，就算冲突标记。`=======` 单独出现在 Markdown 等文件里很常见，不算。
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const MARKER_WIDTH = 7;
const MARKER_CHARS = ["<", "|", ">"];
// 用方括号而不是反斜杠转义：GNU ERE 里 `\<`、`\>` 是词边界。git 与 JS 两边都认这个写法。
export const MARKER_PATTERN = `^(${MARKER_CHARS.map((c) => `[${c}]{${MARKER_WIDTH}}`).join("|")})( |$)`;
const MARKER_RE = new RegExp(MARKER_PATTERN);

/** 一行是不是冲突标记。 */
export function isConflictMarker(line) {
  return MARKER_RE.test(line);
}

/** 解析 `git grep -n` 的输出（`路径:行号:内容`），只留真是标记的行（防 git 与 JS 正则口径不一）。 */
export function parseGrepOutput(output) {
  const hits = [];
  for (const raw of output.split(/\r?\n/)) {
    const match = /^(.+?):(\d+):(.*)$/.exec(raw);
    if (!match) continue;
    const [, file, line, text] = match;
    if (isConflictMarker(text)) hits.push({ file, line: Number(line), text });
  }
  return hits;
}

function scan(cwd) {
  const result = spawnSync("git", ["grep", "-n", "-I", "-E", MARKER_PATTERN], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  // git grep：0 有命中，1 没命中，其它是出错。
  if (result.status === 1) return [];
  if (result.status !== 0) {
    throw new Error(`git grep failed (${result.status}): ${result.stderr || result.error}`);
  }
  return parseGrepOutput(result.stdout);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hits = scan(process.cwd());
  if (hits.length > 0) {
    for (const hit of hits) console.error(`${hit.file}:${hit.line}: ${hit.text}`);
    console.error(`check:conflict-markers: ${hits.length} leftover merge conflict marker(s)`);
    process.exit(1);
  }
  console.log("check:conflict-markers: ok");
}
