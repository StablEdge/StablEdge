// channel-v1 的 x-fields 子字段（message.mentioned / backfill / create_time_ms、
// outbound message.dedupe_key / reply_in_thread 等）在 Rust 侧只能经 codegen 生成的
// 常量与 accessor 读写（src-tauri/src/channel/generated_*.rs）。手写的裸字符串 key 改名时
// 不会跟着 schema 变，类型不符时也不会报：这正是 Q118 要防的回退。
//
// 本检查扫 src-tauri/src/channel/** 与 src-tauri/src/issues/intake/**，禁止出现与下列 key
// 完全相同的字符串字面量。豁免：generated_* 文件、tests/ 目录、*_tests.rs / tests.rs、
// #[cfg(test)] 块、注释行。已接入 `npm run check:all`。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const SCANNED_DIRS = ["src-tauri/src/channel", "src-tauri/src/issues/intake"];
export const FORBIDDEN_KEYS = Object.freeze([
  "mentioned",
  "backfill",
  "create_time",
  "create_time_ms",
  "dedupe_key",
  "reply_in_thread",
]);

const SOURCE_EXTENSION = ".rs";
const EXEMPT_FILE = /^generated_|(^|_)tests\.rs$/;
const EXEMPT_DIR = "tests";
const CFG_TEST = /#\[cfg\(test\)\]/;
const COMMENT_LINE = /^\s*\/\//;
// Rust 普通字符串字面量（不处理 raw string：channel 代码里没有用 r"..." 写 key 的先例）。
const STRING_LITERAL = /"((?:[^"\\]|\\.)*)"/g;
const FORBIDDEN = new Set(FORBIDDEN_KEYS);

function stripLiteralsAndComments(line) {
  return line.replace(STRING_LITERAL, '""').replace(/\/\/.*$/, "");
}

function braceDelta(line) {
  const code = stripLiteralsAndComments(line);
  let delta = 0;
  for (const ch of code) {
    if (ch === "{") delta += 1;
    else if (ch === "}") delta -= 1;
  }
  return delta;
}

/** 每行是否在 `#[cfg(test)]` 修饰的条目里（含属性行本身）。 */
function testLines(lines) {
  const inside = new Array(lines.length).fill(false);
  for (let start = 0; start < lines.length; start += 1) {
    if (!CFG_TEST.test(lines[start])) continue;
    let depth = 0;
    let opened = false;
    let end = start;
    for (; end < lines.length; end += 1) {
      inside[end] = true;
      const code = stripLiteralsAndComments(lines[end]).replace(CFG_TEST, "");
      if (code.includes("{")) opened = true;
      depth += braceDelta(lines[end]);
      if (opened && depth <= 0) break;
      // `#[cfg(test)] use ...;` / `mod tests;` 这类没有块的条目：遇到分号就结束。
      if (!opened && code.trim().endsWith(";")) break;
    }
    start = end;
  }
  return inside;
}

/** 返回 `{ file, line, key, text }` 列表；空列表表示通过。 */
export function findXFieldLiterals(source, file = "<inline>") {
  const lines = source.split(/\r?\n/);
  const exempt = testLines(lines);
  const hits = [];
  lines.forEach((text, index) => {
    if (exempt[index] || COMMENT_LINE.test(text)) return;
    for (const match of text.matchAll(STRING_LITERAL)) {
      if (FORBIDDEN.has(match[1])) {
        hits.push({ file, line: index + 1, key: match[1], text: text.trim() });
      }
    }
  });
  return hits;
}

export function isExemptPath(relative) {
  const parts = relative.split(/[\\/]/);
  return EXEMPT_FILE.test(parts[parts.length - 1]) || parts.slice(0, -1).includes(EXEMPT_DIR);
}

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (path.extname(entry.name) === SOURCE_EXTENSION) out.push(full);
  }
  return out;
}

export function scannedFiles(root = repo) {
  return SCANNED_DIRS.flatMap((dir) => walk(path.join(root, dir), [])).filter(
    (full) => !isExemptPath(path.relative(root, full)),
  );
}

export function checkRepo(root = repo) {
  return scannedFiles(root).flatMap((full) =>
    findXFieldLiterals(fs.readFileSync(full, "utf8"), path.relative(root, full)),
  );
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const hits = checkRepo();
  if (hits.length > 0) {
    console.error(
      "channel x-fields: bare string keys found; use the generated *_FIELD constants / accessors " +
        "from src-tauri/src/channel/generated_*.rs instead:",
    );
    for (const item of hits) {
      console.error(`  ${item.file}:${item.line} ["${item.key}"] ${item.text}`);
    }
    process.exit(1);
  }
  console.log(`channel x-fields: ${scannedFiles().length} files ok`);
}
