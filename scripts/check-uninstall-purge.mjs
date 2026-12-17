// Q-107 甲：卸载时的数据清理（src-tauri/windows/uninstall-purge.nsh + hooks.nsi）静态检查。
//
// - RMDir 只能删经 StablEdgeResolvePurgePath 校验后的 $SePurgePath，且删前有校验和判空；
// - 删除目录名取 ${PRODUCTNAME}，基目录只能是 $APPDATA / $LOCALAPPDATA，不写死 "StablEdge"；
//   直接调校验宏的只认登记过的精确组合（安装目录 + wt、安装目录 + skill-runtime、WT fragment 基目录 + ${PRODUCTNAME}）；
// - 清理宏的第一判断是「是否升级」；
// - hooks.nsi 接好了 PREUNINSTALL（结束进程 → 撤沙箱持久授权 → 清凭据）与 POSTUNINSTALL（清目录、删随包 WT 与 WT fragment、
//   撤纯终端宿主的通知身份）；
//   PREINSTALL 在结束进程之后重置随包 skill-runtime\（不论是否升级）；
// - POSTINSTALL 无条件补记安装语言（A1）：静默安装不写它，卸载时就会弹语言选择框；
// - 模板后定义的符号（${PRODUCTNAME}、$UpdateMode 等）只在宏体里用；
// - NSIS 与宿主的清凭据 / 撤授权参数、ss 目录名一致；主程序在建应用之前分流这两个参数，入口很薄。
// 三种情况下实际删什么由 uninstall-purge-nsis.mjs 的模拟器在测试里断言。
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  FILES,
  PURGE_PATH_VAR,
  RESOLVE_MACRO,
  loadSources,
  parseMacros,
  readDefines,
  stripComment,
  tokens,
} from "./uninstall-purge-nsis.mjs";

export const RULE = Object.freeze({
  RMDIR_UNVALIDATED: "rmdir-unvalidated",
  RMDIR_UNGUARDED: "rmdir-without-resolve",
  HARDCODED_DIR: "hardcoded-product-dir",
  UPDATE_NOT_FIRST: "update-check-not-first",
  HOOK_WIRING: "hook-wiring",
  CONSTANT_DRIFT: "constant-drift",
  MAIN_DISPATCH: "main-dispatch",
  TEMPLATE_ORDER: "template-symbol-at-top-level",
  LANGUAGE_NOT_SAVED: "install-language-not-saved",
});

/**
 * 安装语言写到模板 MUI_LANGDLL_REGISTRY_* 指的位置：卸载器 MUI_UNGETLANGUAGE 只读这里，
 * 写到别处（哪怕同一个键名）卸载时仍会弹语言框。
 */
export const LANGUAGE_SAVE_LINE =
  'WriteRegStr ${MUI_LANGDLL_REGISTRY_ROOT} "${MUI_LANGDLL_REGISTRY_KEY}" ' +
  '"${MUI_LANGDLL_REGISTRY_VALUENAME}" $LANGUAGE';
export const POSTINSTALL_HOOK = "NSIS_HOOK_POSTINSTALL";

/** 允许的删除基目录与子目录参数（原样比较宏调用实参）。 */
export const ALLOWED_BASES = Object.freeze(["$APPDATA", "$LOCALAPPDATA"]);
export const PRODUCT_DIR_ARG = "${PRODUCTNAME}";
export const ALLOWED_LEAVES = Object.freeze(["", "${STABLEDGE_SNAPSHOT_DIR}"]);
/** 终端版 Windows Terminal profile fragment 的基目录：nsh 的 define 必须原样是这个值。 */
export const WT_FRAGMENTS_BASE = "$LOCALAPPDATA\\Microsoft\\Windows Terminal\\Fragments";
export const WT_FRAGMENTS_BASE_ARG = "${STABLEDGE_WT_FRAGMENTS_BASE}";
/** 宏体里直接调校验宏时允许的实参（BASE DIR LEAF），按宏名精确登记，别处一律不许直接调。 */
export const RESOLVE_CALLS = Object.freeze({
  StablEdgePurgeTree: ["${BASE}", "${DIR}", "${LEAF}"],
  StablEdgeRemoveDirIfEmpty: ["${BASE}", "${DIR}", ""],
  StablEdgeRemoveBundledTerminal: ["$INSTDIR", "${STABLEDGE_BUNDLED_TERMINAL_DIR}", ""],
  StablEdgeRemoveWtFragment: [WT_FRAGMENTS_BASE_ARG, PRODUCT_DIR_ARG, ""],
  StablEdgeResetBundledSkillRuntime: ["$INSTDIR", "${STABLEDGE_SKILL_RUNTIME_DIR}", ""],
});
/** PREINSTALL 必须在结束进程之后重置随包 skill-runtime\（不留旧版嵌套包，理由见 nsh 宏注释）。 */
export const PREINSTALL_HOOK = "NSIS_HOOK_PREINSTALL";
export const SKILL_RUNTIME_RESET_MACRO = "StablEdgeResetBundledSkillRuntime";
const PURGE_DIR_MACROS = /^!insertmacro\s+(StablEdgePurgeTree|StablEdgeRemoveDirIfEmpty)\b(.*)$/;
const UPDATE_FIRST = "${If} $UpdateMode = 1";
/** 必须以「是否升级」开头的清理宏。 */
export const UPDATE_GATED_MACROS = Object.freeze([
  "StablEdgePostUninstallPurge",
  "StablEdgePurgeCredentials",
  "StablEdgeCleanupSandboxGrants",
  "StablEdgeRemoveBundledTerminal",
  "StablEdgeRemoveWtFragment",
  "StablEdgeRemoveTerminalNotifyAumid",
  "StablEdgeRemoveTerminalHostAutostart",
]);
/**
 * POSTUNINSTALL 必须接上的清理宏：数据清理、安装目录下随包 Windows Terminal 的整目录删除，
 * 终端版写给当前用户 Windows Terminal 的 profile fragment 目录，以及纯终端宿主登记的通知身份与开机自启项。
 */
export const POSTUNINSTALL_MACROS = Object.freeze([
  "StablEdgePostUninstallPurge",
  "StablEdgeRemoveBundledTerminal",
  "StablEdgeRemoveWtFragment",
  "StablEdgeRemoveTerminalNotifyAumid",
  "StablEdgeRemoveTerminalHostAutostart",
]);
const RESOLVE_CALL = `!insertmacro ${RESOLVE_MACRO} `;
const INCLUDE_LINE = '!include "${__FILEDIR__}\\uninstall-purge.nsh"';
const MAIN_ARM = "Some(agent_desktop::uninstall::PURGE_CREDENTIALS_ARG)";
const MAIN_CALL = "agent_desktop::uninstall::purge_credentials()";
const GRANTS_ARM = "Some(agent_desktop::uninstall::CLEANUP_SANDBOX_GRANTS_ARG)";
const GRANTS_CALL = "agent_desktop::uninstall::cleanup_sandbox_grants()";
/** 兜底分支：其余参数（含终端版自检）交给库里的 `run_from_args`，它再进 `run()`。 */
const MAIN_FALLBACK = "_ => agent_desktop::run_from_args()";
/** 清凭据入口不许碰的东西：Tauri 应用、生命周期、sidecar、受 e2e 覆盖影响的数据根。 */
const HEAVY_ENTRY = /\btauri::|\bapp_lifecycle\b|\bsidecar::|data_root::current\b|\bconfig_dir\(/;
/**
 * Tauri 模板（installer.nsi）先 include 钩子（L29）、后定义这些符号（L35 起的 !define、
 * L66 / L402 的 Var）：在钩子文件顶层用它们不会得到模板的值，只能写在宏体里。
 */
const TEMPLATE_SYMBOLS =
  /\$\{(PRODUCTNAME|MAINBINARYNAME|BUNDLEID|MANUPRODUCTKEY|MUI_LANGDLL_REGISTRY_\w+)\}|\$(UpdateMode|DeleteAppDataCheckboxState|PassiveMode)\b/;

const codeLines = (text) => text.split(/\r?\n/).map((raw) => stripComment(raw).trim());
const quoted = (line) => [...line.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
/** 引号里的路径写死了产品目录：`…\StablEdge…`，或与 APPDATA 同串出现。日志文字不算。 */
const hardcodedPath = (text) =>
  /\\StablEdge\b/.test(text) || (/APPDATA/.test(text) && /StablEdge/.test(text));
const rustConst = (text, name) =>
  new RegExp(`pub const ${name}: &str = "([^"]*)";`).exec(text)?.[1];

function checkDeletes(sources, add) {
  for (const key of ["hooks", "nsh"]) {
    for (const line of codeLines(sources[key])) {
      if (/^RMDir\b/i.test(line) && tokens(line).at(-1) !== PURGE_PATH_VAR) {
        add(RULE.RMDIR_UNVALIDATED, FILES[key], line);
      }
      if (quoted(line).some(hardcodedPath)) add(RULE.HARDCODED_DIR, FILES[key], line);
      const call = PURGE_DIR_MACROS.exec(line);
      if (call) {
        const [base, dir, leaf = ""] = tokens(call[2]);
        const ok =
          ALLOWED_BASES.includes(base) && dir === PRODUCT_DIR_ARG && ALLOWED_LEAVES.includes(leaf);
        if (!ok) add(RULE.HARDCODED_DIR, FILES[key], line);
      }
    }
  }
}

function checkMacros(sources, add) {
  const macros = parseMacros(`${sources.nsh}\n${sources.hooks}`);
  for (const macro of macros.values()) {
    const rmdir = macro.lines.findIndex((line) => /^RMDir\b/i.test(line));
    if (rmdir < 0) continue;
    const resolve = macro.lines.findIndex((line) => line.startsWith(RESOLVE_CALL));
    const guard = macro.lines.findIndex(
      (line, i) => i > resolve && /^\$\{(If|ElseIf)\}/.test(line) && line.includes(PURGE_PATH_VAR),
    );
    if (resolve < 0 || guard < 0 || guard > rmdir) {
      add(RULE.RMDIR_UNGUARDED, FILES.nsh, `${macro.name}: ${macro.lines[rmdir]}`);
    }
  }
  checkResolveCalls(macros, add);
  for (const name of UPDATE_GATED_MACROS) {
    const first = macros.get(name)?.lines.find((line) => line.startsWith("${"));
    if (first !== UPDATE_FIRST) {
      add(RULE.UPDATE_NOT_FIRST, FILES.nsh, `${name}: ${first ?? "missing"}`);
    }
  }
  const pre = macros.get("NSIS_HOOK_PREUNINSTALL")?.lines ?? [];
  const kill = pre.indexOf("!insertmacro KillBundledAppProcesses");
  const purge = pre.indexOf("!insertmacro StablEdgePurgeCredentials");
  if (kill < 0 || purge < kill) {
    add(RULE.HOOK_WIRING, FILES.hooks, "PREUNINSTALL must purge credentials after the kill");
  }
  const grants = pre.indexOf("!insertmacro StablEdgeCleanupSandboxGrants");
  if (kill < 0 || grants < kill || (purge >= 0 && grants > purge)) {
    add(
      RULE.HOOK_WIRING,
      FILES.hooks,
      "PREUNINSTALL must clean sandbox grants after the kill and before the credential purge",
    );
  }
  const install = macros.get(PREINSTALL_HOOK)?.lines ?? [];
  const installKill = install.indexOf("!insertmacro KillBundledAppProcesses");
  const reset = install.indexOf(`!insertmacro ${SKILL_RUNTIME_RESET_MACRO}`);
  if (installKill < 0 || reset < installKill) {
    add(
      RULE.HOOK_WIRING,
      FILES.hooks,
      "PREINSTALL must reset the bundled skill-runtime after the kill",
    );
  }
  const post = macros.get("NSIS_HOOK_POSTUNINSTALL")?.lines ?? [];
  for (const name of POSTUNINSTALL_MACROS) {
    if (!post.includes(`!insertmacro ${name}`)) {
      add(RULE.HOOK_WIRING, FILES.hooks, `POSTUNINSTALL must insert ${name}`);
    }
  }
  if (!codeLines(sources.hooks).includes(INCLUDE_LINE)) {
    add(RULE.HOOK_WIRING, FILES.hooks, INCLUDE_LINE);
  }
  checkLanguageSaved(macros, add);
}

/** 直接调校验宏的实参必须与 RESOLVE_CALLS 里该宏登记的组合完全一致。 */
function checkResolveCalls(macros, add) {
  for (const macro of macros.values()) {
    for (const line of macro.lines) {
      if (!line.startsWith(RESOLVE_CALL)) continue;
      const [base, dir, leaf = ""] = tokens(line.slice(RESOLVE_CALL.length));
      const allowed = RESOLVE_CALLS[macro.name];
      if (!allowed || allowed.join("|") !== [base, dir, leaf].join("|")) {
        add(RULE.HARDCODED_DIR, FILES.nsh, `${macro.name}: ${line}`);
      }
    }
  }
}

/** POSTINSTALL 必须在任何条件之前原样写安装语言：套在 ${If} 里的写法可能漏掉 /S 这条路。 */
function checkLanguageSaved(macros, add) {
  const lines = macros.get(POSTINSTALL_HOOK)?.lines ?? [];
  const save = lines.indexOf(LANGUAGE_SAVE_LINE);
  const branch = lines.findIndex((line) => /^\$\{|^(Goto|If\w+|StrCmp|IntCmp)\b/i.test(line));
  if (save < 0 || (branch >= 0 && branch < save)) {
    add(RULE.LANGUAGE_NOT_SAVED, FILES.hooks, `${POSTINSTALL_HOOK}: ${LANGUAGE_SAVE_LINE}`);
  }
}

function checkTopLevel(sources, add) {
  for (const key of ["hooks", "nsh"]) {
    let inMacro = false;
    for (const line of codeLines(sources[key])) {
      if (/^!macro\s/.test(line)) inMacro = true;
      else if (/^!macroend\b/.test(line)) inMacro = false;
      else if (!inMacro && TEMPLATE_SYMBOLS.test(line)) add(RULE.TEMPLATE_ORDER, FILES[key], line);
    }
  }
}

function checkHost(sources, add) {
  const defines = readDefines(sources.nsh);
  const pairs = [
    [
      defines.STABLEDGE_PURGE_CREDENTIALS_ARG,
      rustConst(sources.uninstallRs, "PURGE_CREDENTIALS_ARG"),
      FILES.uninstallRs,
    ],
    [
      defines.STABLEDGE_CLEANUP_SANDBOX_GRANTS_ARG,
      rustConst(sources.uninstallRs, "CLEANUP_SANDBOX_GRANTS_ARG"),
      FILES.uninstallRs,
    ],
    [
      defines.STABLEDGE_SNAPSHOT_DIR,
      rustConst(sources.dataRootRs, "SKILL_SNAPSHOT_DIR"),
      FILES.dataRootRs,
    ],
  ];
  for (const [nsis, rust, file] of pairs) {
    if (!nsis || nsis !== rust) add(RULE.CONSTANT_DRIFT, file, `nsh=${nsis} rust=${rust}`);
  }
  const fragments = defines.STABLEDGE_WT_FRAGMENTS_BASE;
  if (fragments !== WT_FRAGMENTS_BASE) {
    add(RULE.CONSTANT_DRIFT, FILES.nsh, `STABLEDGE_WT_FRAGMENTS_BASE=${fragments}`);
  }
  const fallback = sources.mainRs.indexOf(MAIN_FALLBACK);
  for (const [armText, call] of [
    [MAIN_ARM, MAIN_CALL],
    [GRANTS_ARM, GRANTS_CALL],
  ]) {
    const arm = sources.mainRs.indexOf(armText);
    if (arm < 0 || fallback < arm || !sources.mainRs.includes(call)) {
      add(
        RULE.MAIN_DISPATCH,
        FILES.mainRs,
        `${armText} must dispatch before agent_desktop::run_from_args()`,
      );
    }
  }
  const code = sources.uninstallRs.split(/\r?\n/).filter((line) => !/^\s*\/\//.test(line));
  for (const line of code) {
    if (HEAVY_ENTRY.test(line)) add(RULE.MAIN_DISPATCH, FILES.uninstallRs, line.trim());
  }
}

/** sources 形如 loadSources() 的返回值；返回 { rule, file, text } 列表。 */
export function findPurgeViolations(sources) {
  const hits = [];
  const add = (rule, file, text) => hits.push({ rule, file, text });
  checkDeletes(sources, add);
  checkMacros(sources, add);
  checkTopLevel(sources, add);
  checkHost(sources, add);
  return hits;
}

export function checkRepo() {
  return findPurgeViolations(loadSources());
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const violations = checkRepo();
  if (violations.length > 0) {
    console.error("uninstall purge: unsafe or miswired cleanup in the NSIS hooks:");
    for (const item of violations) console.error(`  ${item.file} [${item.rule}] ${item.text}`);
    process.exit(1);
  }
  console.log("uninstall purge: hooks ok");
}
