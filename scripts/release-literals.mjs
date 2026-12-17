/**
 * 发行产物里不许出现的地址明文（测试环境、内网段、本机开发端口）。check-bundle --post 查
 * stabledge-tui.exe、check-tui-dist.mjs 查纯终端版 zip，用的都是这一份规则。
 *
 * 服务器表经 include_str 进二进制前已加密，正式构建不会出现明文；命中说明 dev 配置混进了
 * 发行构建。按 latin1（UTF-8 / ASCII 字节）和 UTF-16LE（Windows 宽字符串）各扫一遍。
 *
 * 第三方运行时（python 标准库、node、git…）自带 `localhost:8xxx` 示例与默认值，不是我们
 * 写进去的：这些目录里只记录、不判失败，且只豁免 `localhost:8`，另两项照样判失败。
 *
 * 匹配口径分两档：
 *   - 我们自己的文件（stabledge-tui.exe、agent-sidecar.exe、office-worker/*.mjs…）按纯子串
 *     匹配。Rust 等编译产物把字符串字面量首尾相接放在只读段里，前后字节可能正好是别的字面量
 *     的字母数字，加词边界会漏掉真实泄露；check-bundle 查安装包里的 stabledge-tui.exe 也是
 *     这一档（它不扫 office-worker/node_modules）。
 *   - 第三方运行时目录按 LITERAL_BOUNDARIES 带词边界匹配，避免第三方文档里的同名子串误报。
 */
import fs from "node:fs";
import path from "node:path";

export const FORBIDDEN_RELEASE_LITERALS = Object.freeze(["localhost:8"]);

/** 只在第三方运行时目录里豁免的那一项。 */
export const THIRD_PARTY_EXEMPT_LITERAL = "localhost:8";

/**
 * 带词边界匹配时，命中处前一个 / 后一个字符（ASCII）落在这些集合里就不算命中；为 null 表示
 * 这一侧不设边界。非 ASCII 字符（UTF-8 多字节、UTF-16 的非 ASCII 码元）一律当作边界，宁可多报。
 *   - `localhost:8`：本来就是前缀匹配，用来抓 8xxx 端口，不加边界；第三方目录里它只记录。
 */
export const LITERAL_BOUNDARIES = Object.freeze({
  "localhost:8": Object.freeze({ before: null, after: null }),
});

/** 第三方运行时目录（相对产物根，统一用 `/`）：豁免 `localhost:8`，并按词边界匹配。 */
export const THIRD_PARTY_LOCALHOST_EXEMPT_PREFIXES = Object.freeze([
  "python/",
  "node/",
  "git/",
  "ripgrep/",
  "ffmpeg/",
  "skill-runtime/",
  "office-worker/node_modules/",
]);

const ENCODINGS = Object.freeze(["latin1", "utf16le"]);
/** 每种编码一个字符占的字节数（只看 ASCII 邻字符）。 */
const CHAR_BYTES = Object.freeze({ latin1: 1, utf16le: 2 });
const ASCII_LIMIT = 0x80;

/** `buf` 在 `offset` 处按 `encoding` 读出的那个 ASCII 字符；越界或非 ASCII 返回 null。 */
function asciiAt(buf, offset, encoding) {
  const width = CHAR_BYTES[encoding];
  if (offset < 0 || offset + width > buf.length) return null;
  const code = width === 1 ? buf[offset] : buf.readUInt16LE(offset);
  return code < ASCII_LIMIT ? String.fromCharCode(code) : null;
}

function blockedBy(pattern, char) {
  return pattern !== null && char !== null && pattern.test(char);
}

/** `needle`（已按 `encoding` 编码）在 `buf` 里有没有一处前后都满足 `boundary` 的出现。 */
function includesBounded(buf, needle, encoding, boundary) {
  const width = CHAR_BYTES[encoding];
  for (let at = buf.indexOf(needle); at !== -1; at = buf.indexOf(needle, at + 1)) {
    const before = asciiAt(buf, at - width, encoding);
    const after = asciiAt(buf, at + needle.length, encoding);
    if (!blockedBy(boundary.before, before) && !blockedBy(boundary.after, after)) return true;
  }
  return false;
}

/**
 * 返回 `buf` 里命中的禁用字面量（去重，按规则表顺序）。默认纯子串匹配；`bounded: true` 时按
 * LITERAL_BOUNDARIES 带词边界（表里没有的字面量仍按子串）。
 */
export function findForbiddenLiterals(
  buf,
  literals = FORBIDDEN_RELEASE_LITERALS,
  { bounded = false } = {},
) {
  const hits = [];
  for (const literal of literals) {
    const boundary = bounded ? LITERAL_BOUNDARIES[literal] : undefined;
    const found = ENCODINGS.some((encoding) => {
      const needle = Buffer.from(literal, encoding);
      return boundary ? includesBounded(buf, needle, encoding, boundary) : buf.includes(needle);
    });
    if (found) hits.push(literal);
  }
  return hits;
}

/** 相对路径是否落在第三方运行时目录里。 */
export function isThirdPartyPath(relPath) {
  const normalized = relPath.replaceAll("\\", "/");
  return THIRD_PARTY_LOCALHOST_EXEMPT_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * 把一个文件的命中分成「判失败」与「只记录」。`relPath` 相对产物根。
 * @returns {{ issues: string[], notes: string[] }}
 */
export function classifyLiteralHits(relPath, hits) {
  const issues = [];
  const notes = [];
  for (const literal of hits) {
    if (literal === THIRD_PARTY_EXEMPT_LITERAL && isThirdPartyPath(relPath)) {
      notes.push(`${relPath}：第三方运行时含 ${literal}（不判失败）`);
    } else {
      issues.push(`${relPath}：含禁用字面量 ${literal}`);
    }
  }
  return { issues, notes };
}

/** 递归列出目录下所有普通文件（不跟随链接），返回相对 `root` 的 `/` 路径。 */
export function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) out.push(path.relative(root, abs).replaceAll("\\", "/"));
    }
  };
  walk(root);
  return out;
}

/** 扫描整个目录；第三方运行时目录带词边界，其余纯子串。`readFile` 可替换以便单测。 */
export function scanTreeForLiterals(root, { readFile = fs.readFileSync } = {}) {
  const issues = [];
  const notes = [];
  for (const rel of listFiles(root)) {
    const hits = findForbiddenLiterals(readFile(path.join(root, rel)), FORBIDDEN_RELEASE_LITERALS, {
      bounded: isThirdPartyPath(rel),
    });
    const result = classifyLiteralHits(rel, hits);
    issues.push(...result.issues);
    notes.push(...result.notes);
  }
  return { issues, notes };
}
