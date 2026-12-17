// Q457 8-4 第 2 条：插件工作室预览只能由用户在应用界面上启动。运行期拦截点是
// `plugin/window/guard.rs` 的 SURFACE_ONLY_COMMANDS；本检查盯住源码里的调用点，
// 防止有人绕开工作室面板，从别的命令、宿主服务路由或 sidecar 里拉起预览：
//   1. Rust 侧 `preview::start(` 只许出现在工作室命令入口、模块自身与其测试里；
//   2. 前端 `startStudioPreview(` 只许出现在工作室 API、面板、预览启动 hook 及其测试里；
//   3. 宿主安全服务路由与 sidecar（排除 skills 目录）里不得出现预览启动命令名。
// 路径一律按仓库根相对、`/` 分隔比较，Windows 与 POSIX 结果一致。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 仓库内统一的路径分隔符。 */
const POSIX_SEP = "/";
const WINDOWS_SEP = /\\/g;
const LINE_BREAK = /\r?\n/;

/** 工作室宿主模块与前端功能目录。 */
export const STUDIO_RUST_DIR = "src-tauri/src/plugin_studio";
export const STUDIO_FRONTEND_DIR = "src/features/plugin-studio";

/** 规则 1：Rust 侧预览启动函数。 */
export const RUST_SCAN_ROOT = "src-tauri/src";
export const RUST_EXTENSIONS = Object.freeze([".rs"]);
export const RUST_START_CALL = /(?<!\w)preview::start\(/;
export const RUST_START_ALLOWED_FILES = Object.freeze([
  `${STUDIO_RUST_DIR}/commands.rs`,
  `${STUDIO_RUST_DIR}/mod.rs`,
]);
/** 工作室模块直属（不递归）的 `*_tests.rs`。 */
export const RUST_TEST_SUFFIX = "_tests.rs";

/** 规则 2：前端预览启动函数。 */
export const FRONTEND_SCAN_ROOT = "src";
export const FRONTEND_EXTENSIONS = Object.freeze([".ts", ".tsx", ".js", ".jsx"]);
export const FRONTEND_START_CALL = /(?<![\w$])startStudioPreview\(/;
export const FRONTEND_START_ALLOWED_FILES = Object.freeze([
  `${STUDIO_FRONTEND_DIR}/studioApi.ts`,
  `${STUDIO_FRONTEND_DIR}/PluginStudioPanel.tsx`,
  // 前端分支新建，先登记
  `${STUDIO_FRONTEND_DIR}/useStudioPreviewLauncher.ts`,
]);
/** 白名单源文件对应的测试：同目录 `<stem>.test.ts(x)` 或 `<stem>.<名>.test.ts(x)`。 */
const SOURCE_EXTENSION = /\.[jt]sx?$/;
const TEST_FILE_TAIL = String.raw`(?:\.[\w-]+)?\.test\.[jt]sx?$`;

/** 规则 3：这些目录里不得出现预览启动命令名。 */
export const FORBIDDEN_COMMAND = "plugin_studio_preview_start";
export const FORBIDDEN_SCAN_ROOTS = Object.freeze(["src-tauri/src/security/server", "python/app"]);
/** 不扫描、不进入的目录。 */
export const EXCLUDED_DIRS = Object.freeze(["python/app/skills"]);
/** 任何位置遇到都跳过的缓存 / 依赖目录名。 */
const SKIPPED_DIR_NAMES = new Set([
  "__pycache__",
  ".pytest_cache",
  ".ruff_cache",
  ".mypy_cache",
  "node_modules",
]);

export const RULE = Object.freeze({
  RUST_START: "rust-preview-start-callsite",
  FRONTEND_START: "frontend-start-studio-preview-callsite",
  FORBIDDEN_COMMAND: "preview-start-command-in-forbidden-dir",
  MISSING_ROOT: "scan-root-missing",
});

/** 统一成 `/` 分隔、无 `./` 前缀的相对路径。 */
export function toPosix(file) {
  return file.replace(WINDOWS_SEP, POSIX_SEP).replace(/^\.\//, "");
}

function isUnder(file, dir) {
  return file === dir || file.startsWith(`${dir}${POSIX_SEP}`);
}

function isExcluded(file) {
  return EXCLUDED_DIRS.some((dir) => isUnder(file, dir));
}

function hasExtension(file, extensions) {
  return extensions.includes(path.posix.extname(file));
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isRustStartAllowed(file) {
  if (RUST_START_ALLOWED_FILES.includes(file)) return true;
  return path.posix.dirname(file) === STUDIO_RUST_DIR && file.endsWith(RUST_TEST_SUFFIX);
}

function isFrontendStartAllowed(file) {
  if (FRONTEND_START_ALLOWED_FILES.includes(file)) return true;
  const dir = path.posix.dirname(file);
  const name = path.posix.basename(file);
  return FRONTEND_START_ALLOWED_FILES.some((allowed) => {
    if (path.posix.dirname(allowed) !== dir) return false;
    const stem = path.posix.basename(allowed).replace(SOURCE_EXTENSION, "");
    return new RegExp(`^${escapeRegExp(stem)}${TEST_FILE_TAIL}`).test(name);
  });
}

function isForbiddenScope(file) {
  return FORBIDDEN_SCAN_ROOTS.some((dir) => isUnder(file, dir)) && !isExcluded(file);
}

function inRustScope(file) {
  return isUnder(file, RUST_SCAN_ROOT) && hasExtension(file, RUST_EXTENSIONS);
}

function inFrontendScope(file) {
  return isUnder(file, FRONTEND_SCAN_ROOT) && hasExtension(file, FRONTEND_EXTENSIONS);
}

const matchesRustStart = (line) => RUST_START_CALL.test(line);
const matchesFrontendStart = (line) => FRONTEND_START_CALL.test(line);
const matchesForbiddenCommand = (line) => line.includes(FORBIDDEN_COMMAND);

/** 文件适用的规则：`{ rule, matches(line) }` 列表。 */
function rulesFor(file) {
  const rules = [];
  if (inRustScope(file) && !isRustStartAllowed(file)) {
    rules.push({ rule: RULE.RUST_START, matches: matchesRustStart });
  }
  if (inFrontendScope(file) && !isFrontendStartAllowed(file)) {
    rules.push({ rule: RULE.FRONTEND_START, matches: matchesFrontendStart });
  }
  if (isForbiddenScope(file)) {
    rules.push({ rule: RULE.FORBIDDEN_COMMAND, matches: matchesForbiddenCommand });
  }
  return rules;
}

/**
 * 纯函数：`entries` 为 `{ file, source }`（file 为仓库根相对路径，`\` 或 `/` 分隔均可）。
 * 返回 `{ file, line, rule, text }` 列表；空列表表示通过。
 */
export function findCallsiteViolations(entries) {
  const violations = [];
  for (const entry of entries) {
    const file = toPosix(entry.file);
    const rules = rulesFor(file);
    if (rules.length === 0) continue;
    entry.source.split(LINE_BREAK).forEach((text, index) => {
      for (const { rule, matches } of rules) {
        if (!matches(text)) continue;
        violations.push({ file, line: index + 1, rule, text: text.trim() });
      }
    });
  }
  return violations;
}

function wantsFile(file) {
  return rulesFor(file).length > 0;
}

function walk(root, dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = toPosix(path.relative(root, full).split(path.sep).join(POSIX_SEP));
    // 先判目录再进入：排除目录一个文件都不读。
    if (entry.isDirectory()) {
      if (SKIPPED_DIR_NAMES.has(entry.name) || isExcluded(rel)) continue;
      walk(root, full, out);
    } else if (entry.isFile() && wantsFile(rel)) {
      out.add(rel);
    }
  }
  return out;
}

/** 扫描根列表（去重）；任一根目录不存在时检查失败，避免目录改名后静默放行。 */
export const SCAN_ROOTS = Object.freeze([
  ...new Set([RUST_SCAN_ROOT, FRONTEND_SCAN_ROOT, ...FORBIDDEN_SCAN_ROOTS]),
]);

export function checkRepo(root = repo) {
  const files = new Set();
  const violations = [];
  for (const dir of SCAN_ROOTS) {
    const full = path.join(root, ...dir.split(POSIX_SEP));
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) {
      violations.push({ file: dir, line: 0, rule: RULE.MISSING_ROOT, text: "" });
      continue;
    }
    walk(root, full, files);
  }
  const entries = [...files].sort().map((file) => ({
    file,
    source: fs.readFileSync(path.join(root, ...file.split(POSIX_SEP)), "utf8"),
  }));
  violations.push(...findCallsiteViolations(entries));
  return { files: entries.length, violations };
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const { files, violations } = checkRepo();
  if (violations.length > 0) {
    console.error(
      "studio preview callsites: preview start reached outside the studio surface allowlist:",
    );
    for (const item of violations) {
      console.error(`  ${item.file}:${item.line} [${item.rule}] ${item.text}`);
    }
    process.exit(1);
  }
  console.log(`studio preview callsites: ${files} files ok`);
}
