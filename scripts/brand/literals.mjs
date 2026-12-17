// check-brand-literals 的扫描部分：在代码（非注释、非测试）里找产品名字面量。
// 通用跳过规则（对所有 allowlist 的 scope 生效）：
//   - 注释不算：行注释、块注释、Rust 文档注释、Python docstring（分段器同 check:vendor-literals）；
//   - 测试代码不算：`*.test.*` / `*.spec.*`、`tests/` 等测试目录、`test_*.py` / `*_test.py` /
//     `conftest.py`、Rust 的 `tests.rs` / `*_tests.rs`、`#[cfg(test)]` 条目和只经测试门控声明的模块文件；
//   - 文案目录不扫：`src/i18n/locales/**`、`installer/ui/locales/**`（0.4.6 不换应用正文里的产品名）；
//   - 生成物不扫：GENERATED 里的品牌生成物本来就该含品牌名；
//   - 只扫源码扩展名（.rs / .ts / .tsx / .js / .jsx / .mjs / .cjs / .py），json、css、md、图片不扫。
import fs from "node:fs";
import path from "node:path";

import { findTestOnlyFiles } from "../check-host-spawn-no-window-rules-rust.mjs";
import { hasInnerTestCfg, maskRust, testOnlyRanges } from "../check-host-spawn-no-window-rust.mjs";
import { isTestPath, langOf, toPosix } from "../check-vendor-literals.mjs";
import { LANG, SEGMENT, segment } from "../check-vendor-literals-lexer.mjs";
import { GENERATED, POWERED_BY_NAME } from "./constants.mjs";

/** 要找的字面量：产品显示名，大小写敏感（`.stabledge`、`stabledge://` 这类小写写法是身份层/协议）。 */
export const LITERAL = POWERED_BY_NAME;
export const NEVER_SCAN = Object.freeze(["src/i18n/locales/**", "installer/ui/locales/**"]);
const GENERATED_FILES = new Set(Object.values(GENERATED));
const POSIX_SEP = "/";
const MAX_TEXT = 160;
const SKIP_DIRS = new Set(["node_modules", "target", "dist", "build", "__pycache__", ".venv"]);

const REGEX_SPECIAL = /[.+^${}()|[\]\\]/g;
const GLOBSTAR_SLASH = "**/";
const GLOBSTAR = "**";

// glob → 正则：两个星号跨目录（后跟斜杠时也可匹配零层目录），单个星号不跨 `/`，`?` 单字符。
export function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; ) {
    if (glob.startsWith(GLOBSTAR_SLASH, i)) {
      out += "(?:.*/)?";
      i += GLOBSTAR_SLASH.length;
    } else if (glob.startsWith(GLOBSTAR, i)) {
      out += ".*";
      i += GLOBSTAR.length;
    } else {
      const char = glob[i];
      if (char === "*") out += "[^/]*";
      else if (char === "?") out += "[^/]";
      else out += char.replace(REGEX_SPECIAL, "\\$&");
      i += 1;
    }
  }
  return new RegExp(`^${out}$`);
}

export const matchesAny = (file, regexps) => regexps.some((re) => re.test(file));

/** glob 里第一个通配符之前的目录，作为遍历起点。 */
function globRoot(glob) {
  const wild = glob.search(/[*?]/);
  const head = wild === -1 ? glob : glob.slice(0, wild);
  return head.includes(POSIX_SEP) ? head.slice(0, head.lastIndexOf(POSIX_SEP)) : "";
}

function walk(root, dir, out) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) return out;
  if (fs.statSync(full).isFile()) {
    out.add(dir);
    return out;
  }
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const relative = dir === "" ? entry.name : `${dir}${POSIX_SEP}${entry.name}`;
    if (entry.isDirectory()) walk(root, relative, out);
    else out.add(relative);
  }
  return out;
}

/** scope 并集减去 skip、NEVER_SCAN、生成物与测试文件之后的受检源码（仓库相对、排序）。 */
export function scopedFiles(root, scope, skip) {
  const include = scope.map(globToRegExp);
  const exclude = [...skip, ...NEVER_SCAN].map(globToRegExp);
  const files = new Set();
  for (const glob of scope) walk(root, globRoot(glob), files);
  return [...files]
    .map(toPosix)
    .filter((file) => langOf(file) !== null && matchesAny(file, include))
    .filter((file) => !matchesAny(file, exclude) && !GENERATED_FILES.has(file))
    .filter((file) => !isTestPath(file))
    .sort();
}

function lineStarts(source) {
  const starts = [0];
  for (let j = 0; j < source.length; j += 1) {
    if (source[j] === "\n") starts.push(j + 1);
  }
  return starts;
}

function lineIndexAt(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function rustTestRanges(source) {
  const masked = maskRust(source);
  if (hasInnerTestCfg(masked)) return [[0, source.length]];
  return testOnlyRanges(masked);
}

/** 一份源码里的命中行：`{ file, line, text }`，同一行多处只算一次。 */
export function findLiterals(source, lang, file = "<inline>") {
  const exempt = lang === LANG.RUST ? rustTestRanges(source) : [];
  const inExempt = (offset) => exempt.some(([from, to]) => offset >= from && offset < to);
  const starts = lineStarts(source);
  const lines = source.split("\n");
  const hitLines = new Set();
  for (const seg of segment(source, lang)) {
    if (seg.kind === SEGMENT.COMMENT) continue;
    const text = source.slice(seg.start, seg.end);
    for (let at = text.indexOf(LITERAL); at !== -1; at = text.indexOf(LITERAL, at + 1)) {
      if (!inExempt(seg.start + at)) hitLines.add(lineIndexAt(starts, seg.start + at));
    }
  }
  return [...hitLines]
    .sort((a, b) => a - b)
    .map((line) => ({ file, line: line + 1, text: lines[line].trim().slice(0, MAX_TEXT) }));
}

/** 扫描：返回 `{ files, hits }`。 */
export function scanLiterals(root, scope, skip) {
  const sources = scopedFiles(root, scope, skip).map((file) => ({
    file,
    lang: langOf(file),
    source: fs.readFileSync(path.join(root, file), "utf8"),
  }));
  const rustTestOnly = new Set(findTestOnlyFiles(sources.filter((s) => s.lang === LANG.RUST)));
  const scanned = sources.filter((item) => !rustTestOnly.has(item.file));
  const hits = scanned.flatMap((item) => findLiterals(item.source, item.lang, item.file));
  return { files: scanned.length, hits };
}
