// 用户 11-03 硬约束：透明无框插件窗口除插件自绘内容外必须完全透明，宿主不得出现插件
// 未设计的底色、黑角或描边。本检查盯住插件窗口壳页及其承载层：每一处实色背景类、
// 内联 background 赋值和 WINDOW_SET_BACKDROP 调用，都必须经过统一判断函数
// （isTransparentFramelessWindow / isPluginWindowShell）或带白名单注释
// `plugin-window-bg: allow|gated`（同一行或紧邻的前几行）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 递归扫描的目录（相对仓库根）。 */
export const SCANNED_DIRS = ["src/features/plugin-window"];
/** 单独扫描的壳页相关文件。 */
export const SCANNED_FILES = [
  "src/app/providers/ThemeBridge.tsx",
  "src/features/plugin-workspace/surface/PluginSurfaceHost.tsx",
];
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx"]);
const TEST_FILE = /\.test\.[jt]sx?$/;

/** 注释或门禁调用离命中行最多几行仍算数（注释块通常 1～3 行）。 */
export const LOOKBACK_LINES = 4;
export const ALLOW_MARKER = /plugin-window-bg:\s*(allow|gated)\b/;
export const GATE_CALL = /\b(isTransparentFramelessWindow|isPluginWindowShell)\s*\(/;

export const RULE = Object.freeze({
  SOLID_CLASS: "solid-bg-class",
  INLINE_BACKGROUND: "inline-background",
  BACKDROP: "window-set-backdrop",
});

// bg-* 背景类：排除 bg-transparent 与 hover:/focus: 等状态变体（前面是 `:`），
// 以及 CSS 变量 / data 属性里的 `-bg-`。
const SOLID_CLASS = /(?<![\w:-])bg-(?!transparent\b)[a-z][\w-]*(?:\/\d+)?/;
// 对 background / backgroundColor 赋值（对象字面量或 style 属性），值是 transparent 的除外。
const INLINE_BACKGROUND =
  /\bbackground(?:Color)?\s*(?::|=(?!=))\s*(?!["'`]?transparent\b|TRANSPARENT\b)\S/;
const BACKDROP = /\bWINDOW_SET_BACKDROP\b/;
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;

function ruleOf(line) {
  if (BACKDROP.test(line)) return RULE.BACKDROP;
  if (SOLID_CLASS.test(line)) return RULE.SOLID_CLASS;
  if (INLINE_BACKGROUND.test(line)) return RULE.INLINE_BACKGROUND;
  return null;
}

function isCovered(lines, index) {
  const from = Math.max(0, index - LOOKBACK_LINES);
  return lines
    .slice(from, index + 1)
    .some((line) => ALLOW_MARKER.test(line) || GATE_CALL.test(line));
}

/** 返回 `{ file, line, rule, text }` 列表；空列表表示通过。 */
export function findTransparencyViolations(source, file = "<inline>") {
  const lines = source.split(/\r?\n/);
  const violations = [];
  lines.forEach((text, index) => {
    if (COMMENT_LINE.test(text)) return;
    const rule = ruleOf(text);
    if (rule && !isCovered(lines, index)) {
      violations.push({ file, line: index + 1, rule, text: text.trim() });
    }
  });
  return violations;
}

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (SOURCE_EXTENSIONS.has(path.extname(entry.name)) && !TEST_FILE.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

export function scannedFiles(root = repo) {
  const files = SCANNED_DIRS.flatMap((dir) => walk(path.join(root, dir), []));
  return [...files, ...SCANNED_FILES.map((file) => path.join(root, file))];
}

export function checkRepo(root = repo) {
  return scannedFiles(root).flatMap((full) =>
    findTransparencyViolations(fs.readFileSync(full, "utf8"), path.relative(root, full)),
  );
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const violations = checkRepo();
  if (violations.length > 0) {
    console.error(
      "plugin-window transparency: host background without isTransparentFramelessWindow / " +
        "isPluginWindowShell gate or `plugin-window-bg: allow|gated` comment:",
    );
    for (const item of violations) {
      console.error(`  ${item.file}:${item.line} [${item.rule}] ${item.text}`);
    }
    process.exit(1);
  }
  console.log(`plugin-window transparency: ${scannedFiles().length} files ok`);
}
