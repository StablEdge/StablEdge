// 0.4.6 发版阻塞（0.4.5 同样受影响）：宿主、sidecar、连接器、office-worker、插件 Worker 都没有自己的
// 控制台，起 node.exe / python.exe / git / powershell / ffmpeg 这类控制台子进程时不隐藏窗口，系统就会
// 给它配一个可见的 conhost 黑窗。本检查把「本该在后台悄悄跑的子进程必须隐藏窗口」落到三端：
//   - Rust（`src-tauri/src`、`tui/src`、`installer/src`）：经各 crate 的 `no_window`，规则见 `-rules-rust.mjs`；
//   - Python（sidecar / 连接器 / 官方 Provider）：经 `no_window_kwargs()`，规则见 `-python.mjs`；
//   - Node（office-worker / 官方 Provider / SDK）：`windowsHide: true` 或 `withHiddenWindow()`，
//     规则见 `-node.mjs`。
// 用户本来就要看到窗口的启动点（终端面板、用默认程序 / 外部应用 / 终端打开、退出安装更新包、
// 安装器「开始使用」拉起 App）登记在
// `scripts/host-spawn-no-window-allowlist.json`，每条写文件、定位片段与理由；过期条目同样报错。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadAllowlist, staleAllowlistEntries } from "./check-host-spawn-no-window-allowlist.mjs";
import {
  NODE_EXTENSIONS,
  NODE_SCAN_ROOTS,
  definesNodeFunction,
  nodeViolations,
} from "./check-host-spawn-no-window-node.mjs";
import {
  PYTHON_EXTENSIONS,
  PYTHON_SCAN_ROOTS,
  definesPythonFunction,
  pythonViolations,
} from "./check-host-spawn-no-window-python.mjs";
import {
  RUST_EXTENSIONS,
  RUST_SCAN_ROOTS,
  definesRustFunction,
  rustViolations,
} from "./check-host-spawn-no-window-rules-rust.mjs";
import { LANG, POSIX_SEP, RULE, toPosix } from "./check-host-spawn-no-window-shared.mjs";

export { RULE } from "./check-host-spawn-no-window-shared.mjs";
export {
  HELPER_MODULE,
  INSTALLER_SCAN_ROOT,
  SCAN_ROOT,
  TUI_SCAN_ROOT,
  findTestOnlyFiles,
} from "./check-host-spawn-no-window-rules-rust.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 每端扫哪些目录、哪些扩展名；同一文件按扩展名只归一端。 */
export const SCAN_PLAN = Object.freeze([
  { lang: LANG.RUST, roots: RUST_SCAN_ROOTS, extensions: RUST_EXTENSIONS, run: rustViolations },
  {
    lang: LANG.PYTHON,
    roots: PYTHON_SCAN_ROOTS,
    extensions: PYTHON_EXTENSIONS,
    run: pythonViolations,
  },
  { lang: LANG.NODE, roots: NODE_SCAN_ROOTS, extensions: NODE_EXTENSIONS, run: nodeViolations },
]);
export const SCAN_ROOTS = Object.freeze([...new Set(SCAN_PLAN.flatMap((plan) => plan.roots))]);
const DEFINES_FUNCTION = Object.freeze({
  [LANG.RUST]: definesRustFunction,
  [LANG.PYTHON]: definesPythonFunction,
  [LANG.NODE]: definesNodeFunction,
});
/** 遍历时整个跳过的目录：依赖、构建产物与缓存。 */
const SKIP_DIRS = new Set([
  "node_modules",
  "__pycache__",
  ".pytest_cache",
  ".ruff_cache",
  ".venv",
  "venv",
  "dist",
  "target",
]);

let repoAllowlist = null;
/** 仓库里的白名单（只读一次）；不合法的条目在 `checkRepo` 里报出。 */
function defaultAllowlist() {
  repoAllowlist ??= loadAllowlist(repo).entries;
  return repoAllowlist;
}

const hasExtension = (file, extensions) => extensions.some((ext) => file.endsWith(ext));
const extensionsFor = (dir) =>
  SCAN_PLAN.filter((plan) => plan.roots.includes(dir)).flatMap((plan) => plan.extensions);

/**
 * 纯函数：`entries` 为 `{ file, source }`（仓库根相对路径，`\` 或 `/` 分隔均可），按扩展名分给三端。
 * `options.allowlist` 缺省取仓库白名单；`options.requireAllowlisted` 为真时白名单里每个文件都必须在
 * 扫描结果里（仓库级检查用），否则只核对给了源码的文件。返回 `{ file, line, rule, text }` 列表。
 */
export function findSpawnViolations(entries, options = {}) {
  const allowlist = options.allowlist ?? defaultAllowlist();
  const normalized = entries.map((entry) => ({ ...entry, file: toPosix(entry.file) }));
  const violations = [];
  const scanned = new Map();
  for (const plan of SCAN_PLAN) {
    const own = normalized.filter((entry) => hasExtension(entry.file, plan.extensions));
    const result = plan.run(own, allowlist);
    violations.push(...result.violations);
    for (const [file, info] of result.scanned) scanned.set(file, info);
  }
  const provided = options.requireAllowlisted ? null : new Set(normalized.map((e) => e.file));
  violations.push(...staleAllowlistEntries(allowlist, scanned, provided, DEFINES_FUNCTION));
  return violations;
}

function walk(root, dir, extensions, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(root, full, extensions, out);
    } else if (entry.isFile() && hasExtension(entry.name, extensions)) {
      out.add(toPosix(path.relative(root, full).split(path.sep).join(POSIX_SEP)));
    }
  }
  return out;
}

/**
 * 扫描根不存在时检查失败，避免目录改名后静默放行。`options.allowlist` 可注入白名单条目
 * （夹具测试用）；缺省读 `root` 下的白名单并把不合法条目一并报出。
 */
export function checkRepo(root = repo, options = {}) {
  const files = new Set();
  const violations = [];
  for (const dir of SCAN_ROOTS) {
    const full = path.join(root, ...dir.split(POSIX_SEP));
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) {
      violations.push({ file: dir, line: 0, rule: RULE.MISSING_ROOT, text: "" });
      continue;
    }
    walk(root, full, extensionsFor(dir), files);
  }
  let allowlist = options.allowlist;
  if (allowlist === undefined) {
    const loaded = loadAllowlist(root);
    violations.push(...loaded.problems);
    allowlist = loaded.entries;
  }
  const entries = [...files].sort().map((file) => ({
    file,
    source: fs.readFileSync(path.join(root, ...file.split(POSIX_SEP)), "utf8"),
  }));
  violations.push(...findSpawnViolations(entries, { allowlist, requireAllowlisted: true }));
  return { files: entries.length, violations };
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const { files, violations } = checkRepo();
  if (violations.length > 0) {
    console.error(
      "host spawn no_window: background child processes must hide their console window:",
    );
    for (const item of violations) {
      console.error(`  ${item.file}:${item.line} [${item.rule}] ${item.text}`);
    }
    process.exit(1);
  }
  console.log(`host spawn no_window: ${files} files ok`);
}
