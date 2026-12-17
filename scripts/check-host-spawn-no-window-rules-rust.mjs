// Rust 端规则（宿主 `src-tauri/src`、TUI 客户端 `tui/src` 与图形安装器 `installer/src` 的非测试代码）：
//   1. 每个 `Command::new(` 所在文件里，no_window 调用（`apply_*` / `std_command` / `tokio_command`，
//      或委托给它的 `process::suspended::apply_tokio`）加上已登记包装函数的调用次数不得少于构造次数；
//   2. 每个 rappct `launch_in_container(_with_io)(` 所在文件里，`no_window::windows_creation_flags(` 加上
//      已登记启动参数包装函数的调用次数不得少于启动次数；
//   3. 不得出现 `DETACHED_PROCESS` / `CREATE_NEW_CONSOLE`（与 CREATE_NO_WINDOW 同用时后者失效，管道也会断）；
//   4. 绕过 `Command` 的原生启动：`CreateProcessW(` 所在文件要有同样多的 `CREATE_NO_WINDOW`、
//      `ShellExecuteExW(` 要有 `SW_HIDE`（`use` 导入不算）；`portable_pty::CommandBuilder::new(`
//      （ConPTY）无法隐藏，只能进白名单；
//   5. `open` crate 交给系统默认程序打开（`open::that*` / `open::with*`）：窗口由对方程序决定、
//      无法隐藏，只能是用户主动发起的打开，每个调用点都要进白名单。
// 包装函数必须在登记的文件里定义且本身调用 no_window，否则报 wrapper-unverified。
// 测试代码不查：`*_tests.rs` / `tests.rs` / `tests_*.rs` / `tests/` 目录、`#![cfg(test)]` 文件、
// 只经测试门控 `mod x;` 声明的模块文件（传递），以及文件内 `#[cfg(test)]` 条目。
import {
  blankRanges,
  hasInnerTestCfg,
  maskRust,
  moduleDeclarations,
  moduleFileCandidates,
  testOnlyRanges,
} from "./check-host-spawn-no-window-rust.mjs";
import { entriesFor, isFileExempt, isSiteExempt } from "./check-host-spawn-no-window-allowlist.mjs";
import {
  LANG,
  LINE_BREAK,
  POSIX_SEP,
  RULE,
  count,
  escapeRegExp,
  isUnder,
  lineAt,
  toPosix,
} from "./check-host-spawn-no-window-shared.mjs";

export const SCAN_ROOT = "src-tauri/src";
export const TUI_SCAN_ROOT = "tui/src";
export const INSTALLER_SCAN_ROOT = "installer/src";
export const RUST_SCAN_ROOTS = Object.freeze([SCAN_ROOT, TUI_SCAN_ROOT, INSTALLER_SCAN_ROOT]);
export const RUST_EXTENSIONS = Object.freeze([".rs"]);
/** 唯一的取值出口，本身不查。 */
export const HELPER_MODULE = `${SCAN_ROOT}/process/no_window.rs`;

/** 接收已构造的 `Command` 并在内部套用 no_window 的包装函数；`scope` 内的调用计作覆盖。 */
export const SPAWN_WRAPPERS = Object.freeze([
  {
    name: "run_command",
    definedIn: `${SCAN_ROOT}/ai_runtime/command.rs`,
    scope: `${SCAN_ROOT}/ai_runtime`,
  },
  { name: "run_oneshot", definedIn: `${SCAN_ROOT}/security/exec.rs`, scope: SCAN_ROOT },
  { name: "run_oneshot_live", definedIn: `${SCAN_ROOT}/security/exec.rs`, scope: SCAN_ROOT },
]);

/** 产出带 no_window flags 的 rappct `LaunchOptions` 的包装函数。 */
export const LAUNCH_OPTIONS_WRAPPERS = Object.freeze([
  {
    name: "worker_launch_options",
    definedIn: `${SCAN_ROOT}/plugin/process/windows_options.rs`,
    scope: `${SCAN_ROOT}/plugin/process`,
  },
]);

const COMMAND_SITE = /(?<![\w])Command::new\s*\(/g;
const COMMAND_HELPER_CALL =
  /(?:\bno_window::(?:apply_\w+|std_command|tokio_command)|\bsuspended::apply_tokio)\s*\(/g;
const LAUNCH_SITE = /(?<!\bfn\s+)(?<![\w])launch_in_container(?:_with_io)?\s*\(/g;
const LAUNCH_FLAGS_CALL = /\bno_window::windows_creation_flags\s*\(/g;
const DETACHING_FLAG = /\b(?:DETACHED_PROCESS|CREATE_NEW_CONSOLE)\b/g;
/** `open` crate 里交给系统默认程序打开的函数。 */
const SYSTEM_OPEN_FUNCTIONS = Object.freeze([
  "that",
  "that_detached",
  "that_in_background",
  "with",
  "with_detached",
  "with_in_background",
]);
/** 绕过 `Command` 的原生启动；`cover` 为 null 表示无法隐藏，只能进白名单。 */
const RAW_LAUNCHERS = Object.freeze([
  { site: /(?<![\w])CommandBuilder::new\s*\(/g, cover: null, rule: RULE.RAW_LAUNCH },
  {
    site: /(?<!\bfn\s+)(?<![\w])CreateProcessW\s*\(/g,
    cover: /\bCREATE_NO_WINDOW\b/g,
    rule: RULE.RAW_LAUNCH,
  },
  {
    site: /(?<!\bfn\s+)(?<![\w])ShellExecuteExW\s*\(/g,
    cover: /\bSW_HIDE\b/g,
    rule: RULE.RAW_LAUNCH,
  },
  {
    site: new RegExp(`\\bopen::(?:${SYSTEM_OPEN_FUNCTIONS.join("|")})\\s*\\(`, "g"),
    cover: null,
    rule: RULE.SYSTEM_OPEN,
  },
]);
const USE_STATEMENT = /\buse\s[^;]*;/g;

const TEST_FILE_NAME = /(?:_tests\.rs|^tests\.rs|^tests_\w*\.rs)$/;
const TEST_DIR_SEGMENT = "tests";

const wrapperCall = (name) =>
  new RegExp(`(?<!\\bfn\\s+)(?<![\\w])${escapeRegExp(name)}\\s*\\(`, "g");
const wrapperDefinition = (name) => new RegExp(`\\bfn\\s+${escapeRegExp(name)}\\b`);

export const definesRustFunction = (code, name) => wrapperDefinition(name).test(code);

export function isTestFileName(file) {
  const segments = file.split(POSIX_SEP);
  const dirs = segments.slice(0, -1);
  return TEST_FILE_NAME.test(segments[segments.length - 1]) || dirs.includes(TEST_DIR_SEGMENT);
}

function parse(entries) {
  const files = new Map();
  for (const entry of entries) {
    const file = toPosix(entry.file);
    const masked = maskRust(entry.source);
    const ranges = testOnlyRanges(masked);
    const declarations = moduleDeclarations(entry.source, masked).map((declaration) => ({
      ...declaration,
      gated: ranges.some(([from, to]) => declaration.offset >= from && declaration.offset < to),
    }));
    files.set(file, {
      source: entry.source,
      lines: entry.source.split(LINE_BREAK),
      code: blankRanges(masked, ranges),
      declarations,
      innerTest: hasInnerTestCfg(masked),
    });
  }
  return files;
}

/** 测试专用文件：按文件名、`#![cfg(test)]`、测试门控的 `mod x;`，并沿声明传递。 */
function testOnlyFiles(files) {
  const testOnly = new Set();
  const pending = [];
  const mark = (file) => {
    if (!files.has(file) || testOnly.has(file)) return;
    testOnly.add(file);
    pending.push(file);
  };
  for (const [file, info] of files) {
    if (isTestFileName(file) || info.innerTest) mark(file);
    for (const declaration of info.declarations) {
      if (declaration.gated) moduleFileCandidates(file, declaration).forEach(mark);
    }
  }
  while (pending.length > 0) {
    const file = pending.pop();
    for (const declaration of files.get(file).declarations) {
      moduleFileCandidates(file, declaration).forEach(mark);
    }
  }
  return testOnly;
}

/** 认作测试专用、整份不查的文件（排序后的仓库相对路径），供自测与排查用。 */
export function findTestOnlyFiles(entries) {
  return [...testOnlyFiles(parse(entries))].sort();
}

const siteLines = (info, pattern) =>
  [...info.code.matchAll(pattern)].map((site) => lineAt(info.code, site.index));

function siteViolations(file, info, sitePattern, coverCount, rule, isExempt) {
  const sites = siteLines(info, sitePattern).filter((line) => !isExempt(info.lines[line - 1]));
  if (sites.length <= coverCount) return [];
  return sites.map((line) => {
    const text = `${info.lines[line - 1].trim()} (${sites.length} sites, ${coverCount} hide calls)`;
    return { file, line, rule, text };
  });
}

function wrapperCoverage(file, info, wrappers, used) {
  let covered = 0;
  for (const wrapper of wrappers) {
    if (!isUnder(file, wrapper.scope)) continue;
    const calls = count(info.code, wrapperCall(wrapper.name));
    if (calls > 0) used.add(wrapper);
    covered += calls;
  }
  return covered;
}

function verifyWrapper(files, wrapper, helperPattern) {
  const info = files.get(wrapper.definedIn);
  const ok =
    info !== undefined &&
    wrapperDefinition(wrapper.name).test(info.code) &&
    count(info.code, helperPattern) > 0;
  if (ok) return [];
  return [{ file: wrapper.definedIn, line: 0, rule: RULE.WRAPPER_UNVERIFIED, text: wrapper.name }];
}

function detachingViolations(file, info) {
  const seen = new Set();
  const out = [];
  for (const line of siteLines(info, DETACHING_FLAG)) {
    if (seen.has(line)) continue;
    seen.add(line);
    out.push({ file, line, rule: RULE.DETACHING_FLAG, text: info.lines[line - 1].trim() });
  }
  return out;
}

function rawLaunchViolations(file, info, isExempt) {
  const withoutUse = info.code.replace(USE_STATEMENT, (statement) => " ".repeat(statement.length));
  const out = [];
  for (const launcher of RAW_LAUNCHERS) {
    const cover = launcher.cover === null ? 0 : count(withoutUse, launcher.cover);
    out.push(...siteViolations(file, info, launcher.site, cover, launcher.rule, isExempt));
  }
  return out;
}

/** 候选调用点所在的原文行（不论是否已覆盖），供白名单过期检查。 */
function candidateTexts(info) {
  const patterns = [COMMAND_SITE, LAUNCH_SITE, ...RAW_LAUNCHERS.map((launcher) => launcher.site)];
  const lines = patterns.flatMap((pattern) => siteLines(info, pattern));
  return lines.map((line) => info.lines[line - 1]);
}

/**
 * `entries` 为 `{ file, source }`（`.rs`，仓库根相对路径）。返回
 * `{ violations, scanned }`：scanned 是 Map(file → { lang, code, siteTexts })，供白名单过期检查。
 */
export function rustViolations(entries, allowlist) {
  const files = parse(entries);
  const testOnly = testOnlyFiles(files);
  const usedSpawn = new Set();
  const usedLaunch = new Set();
  const violations = [];
  const scanned = new Map();
  for (const [file, info] of files) {
    if (!RUST_SCAN_ROOTS.some((root) => isUnder(file, root)) || testOnly.has(file)) continue;
    if (file === HELPER_MODULE) continue;
    scanned.set(file, { lang: LANG.RUST, code: info.code, siteTexts: candidateTexts(info) });
    const allowed = entriesFor(allowlist, LANG.RUST, file);
    if (isFileExempt(allowed)) continue;
    const isExempt = (text) => isSiteExempt(allowed, text);
    const commandCover =
      count(info.code, COMMAND_HELPER_CALL) +
      wrapperCoverage(file, info, SPAWN_WRAPPERS, usedSpawn);
    violations.push(
      ...siteViolations(file, info, COMMAND_SITE, commandCover, RULE.BARE_COMMAND, isExempt),
    );
    const launchCover =
      count(info.code, LAUNCH_FLAGS_CALL) +
      wrapperCoverage(file, info, LAUNCH_OPTIONS_WRAPPERS, usedLaunch);
    violations.push(
      ...siteViolations(file, info, LAUNCH_SITE, launchCover, RULE.LAUNCH_FLAGS, () => false),
    );
    violations.push(...rawLaunchViolations(file, info, isExempt));
    violations.push(...detachingViolations(file, info));
  }
  for (const wrapper of usedSpawn) {
    violations.push(...verifyWrapper(files, wrapper, COMMAND_HELPER_CALL));
  }
  for (const wrapper of usedLaunch) {
    violations.push(...verifyWrapper(files, wrapper, LAUNCH_FLAGS_CALL));
  }
  return { violations, scanned };
}
