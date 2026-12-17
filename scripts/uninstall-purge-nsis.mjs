// 卸载清理钩子（src-tauri/windows/uninstall-purge.nsh + hooks.nsi）的 JS 镜像与模拟器，
// 供 check-uninstall-purge.mjs 与其测试使用（Q-107 甲）。
//
// - resolvePurgePath：与 nsh 的 StablEdgeResolvePurgePath 一步一步对应，常量直接读 nsh 的
//   !define；改校验规则时两边一起改。
// - simulate：按 LogicLib 的 If / ElseIf / Else / AndIf / OrIf 语义走一遍卸载钩子，得出
//   「升级 / 未勾选 / 勾选」三种情况下实际会删什么。遇到不认识的条件或指令直接抛错，
//   钩子改了写法就得同步这里，不会静默放过。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const FILES = Object.freeze({
  hooks: "src-tauri/windows/hooks.nsi",
  nsh: "src-tauri/windows/uninstall-purge.nsh",
  uninstallRs: "src-tauri/src/uninstall.rs",
  dataRootRs: "src-tauri/src/storage/data_root.rs",
  mainRs: "src-tauri/src/main.rs",
});

export const PURGE_PATH_VAR = "$SePurgePath";
export const RESOLVE_MACRO = "StablEdgeResolvePurgePath";
export const HOOK_ENTRIES = Object.freeze(["NSIS_HOOK_PREUNINSTALL", "NSIS_HOOK_POSTUNINSTALL"]);
/** 模拟时不展开的宏（含循环），按「校验通过、路径为 BASE\DIR[\LEAF]」处理。 */
const OPAQUE_MACROS = new Set([RESOLVE_MACRO, "StablEdgeScanPurgeText"]);
const SEPARATOR = "\\";
/**
 * Tauri 模板在 insertmacro 时已定义、但不在本仓库文件里的符号。模拟时保留原样 `${NAME}`，
 * 断言里直接写 `$APPDATA\${PRODUCTNAME}` 这种形式。
 */
export const TEMPLATE_DEFINES = Object.freeze({
  PRODUCTNAME: "${PRODUCTNAME}",
  MAINBINARYNAME: "${MAINBINARYNAME}",
});

// ── NSIS 文本解析 ─────────────────────────────────────────────

/** 去掉 `;` / `#` 注释（引号内的不算）。 */
export function stripComment(line) {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") {
      quote = c;
    } else if (c === ";" || c === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

export function readDefines(text) {
  const defines = {};
  const pattern = /^\s*!define\s+(?:\/ifndef\s+)?(\w+)\s+(?:"([^"]*)"|(\S+))/gm;
  for (const match of text.matchAll(pattern)) defines[match[1]] = match[2] ?? match[3];
  return defines;
}

/** 解析 `!macro NAME PARAMS…` … `!macroend`，行已去注释、去首尾空白、去空行。 */
export function parseMacros(text) {
  const macros = new Map();
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = stripComment(raw).trim();
    const open = /^!macro\s+(\w+)(.*)$/.exec(line);
    if (open) {
      const params = open[2].trim().split(/\s+/).filter(Boolean);
      current = { name: open[1], params, lines: [] };
      macros.set(current.name, current);
    } else if (/^!macroend\b/.test(line)) {
      current = null;
    } else if (current && line) {
      current.lines.push(line);
    }
  }
  return macros;
}

export const tokens = (text) =>
  [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);

// ── 路径校验镜像 ───────────────────────────────────────────────

export function loadSources(root = repo) {
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  return Object.fromEntries(Object.entries(FILES).map(([key, file]) => [key, read(file)]));
}

const nshDefines = () => readDefines(fs.readFileSync(path.join(repo, FILES.nsh), "utf8"));

function scan(text, segment) {
  let reason = "";
  let seps = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "*" || c === "?") reason = "wildcard";
    else if (c === SEPARATOR) seps++;
    else if (c === "/" || c === ":") other++;
    if (text.slice(i, i + 2) === "..") reason = "dot-dot";
  }
  if (segment) {
    if (text === "" || text === ".") reason = "bad segment";
    if (seps !== 0 || other !== 0) reason = "separator in segment";
  }
  return { reason, seps };
}

/** full 是否恰为 base\dir 或 base\dir\leaf：整段、大小写敏感比较，不做前缀匹配。 */
export function verifyPurgePath(full, base, dir, leaf = "") {
  const prefix = base + SEPARATOR;
  const expect = leaf === "" ? dir : dir + SEPARATOR + leaf;
  return full.slice(0, prefix.length) === prefix && full.slice(prefix.length) === expect;
}

/** StablEdgeResolvePurgePath 的镜像：通过时 path 为绝对路径，否则 path 为空、reason 写原因。 */
export function resolvePurgePath(base, dir, leaf = "", defines = nshDefines()) {
  const driveRootLen = Number(defines.STABLEDGE_DRIVE_ROOT_LEN);
  const uncMinSeparators = Number(defines.STABLEDGE_UNC_MIN_SEPARATORS);
  let reason = "";
  const baseScan = scan(base, false);
  if (baseScan.reason) reason = baseScan.reason;
  if (base.length === 0) reason = "base empty";
  if (base.slice(-1) === SEPARATOR) reason = "base ends with separator";
  if (base.slice(0, 2) === SEPARATOR + SEPARATOR) {
    if (baseScan.seps < uncMinSeparators) reason = "share root";
  } else if (base.slice(1, 3) !== ":" + SEPARATOR) {
    reason = "base not absolute";
  } else if (base.length <= driveRootLen) {
    reason = "drive root";
  }
  const dirScan = scan(dir, true);
  if (dirScan.reason) reason = dirScan.reason;
  let expect = dir;
  if (leaf !== "") {
    const leafScan = scan(leaf, true);
    if (leafScan.reason) reason = leafScan.reason;
    expect = dir + SEPARATOR + leaf;
  }
  if (reason === "") {
    const full = base + SEPARATOR + expect;
    const fullScan = scan(full, false);
    if (fullScan.reason) reason = fullScan.reason;
    if (!verifyPurgePath(full, base, dir, leaf)) reason = "suffix mismatch";
    if (reason === "") return { path: full, reason };
  }
  return { path: "", reason };
}

// ── 分支模拟 ───────────────────────────────────────────────────

function evalCondition(cond, scenario) {
  const known = {
    "$UpdateMode = 1": scenario.updateMode,
    "$UpdateMode <> 1": !scenario.updateMode,
    "$DeleteAppDataCheckboxState = 1": scenario.deleteAppData,
    [`${PURGE_PATH_VAR} == ""`]: false,
    [`${PURGE_PATH_VAR} != ""`]: true,
    "${Errors}": false,
    '$SePurgeExit != "0"': false,
  };
  if (cond in known) return known[cond];
  if (cond.startsWith("${FileExists} ")) return true;
  throw new Error(`unsupported condition: ${cond}`);
}

/** 宏体里的编译期守卫：!ifdef / !ifndef / !if a ==|!= b / !else / !endif / !error。 */
function applyDirective(stack, word, rest, defines, where) {
  const enabled = stack.every(Boolean);
  if (word === "endif") stack.pop();
  else if (word === "else") stack.push(!stack.pop());
  else if (word === "ifdef") stack.push(defines[rest.trim()] !== undefined);
  else if (word === "ifndef") stack.push(defines[rest.trim()] === undefined);
  else if (word === "if") {
    const [left, op, right] = tokens(rest);
    if (op !== "==" && op !== "!=") throw new Error(`unsupported !if in ${where}: ${rest}`);
    stack.push((left === right) === (op === "=="));
  } else if (word === "error" && enabled) {
    throw new Error(`!error in ${where}: ${rest}`);
  }
}

function applyLogic(frames, word, cond, scenario, active) {
  const top = frames.at(-1);
  if (word === "If") {
    frames.push({ parent: active, taken: false, cond: evalCondition(cond, scenario) });
  } else if (word === "AndIf") {
    top.cond = top.cond && evalCondition(cond, scenario);
  } else if (word === "OrIf") {
    top.cond = top.cond || evalCondition(cond, scenario);
  } else if (word === "EndIf") {
    frames.pop();
  } else {
    top.taken = top.taken || top.cond;
    top.cond = word === "Else" ? true : evalCondition(cond, scenario);
  }
}

/**
 * 按 scenario（{ updateMode, deleteAppData }）依次执行 entries 里的宏，返回动作序列：
 * resolve / rmdir / exec / context / macro（未展开的外部宏，如结束进程）。
 */
export function simulate(macros, entries, scenario, defines = {}) {
  const actions = [];
  const vars = {};
  const run = (name, args) => {
    const macro = macros.get(name);
    if (!macro) throw new Error(`macro not found: ${name}`);
    const bindings = Object.fromEntries(macro.params.map((p, i) => [p, args[i] ?? ""]));
    const expand = (text) =>
      text.replace(/\$\{(\w+)\}/g, (all, key) => bindings[key] ?? defines[key] ?? all);
    const frames = [];
    const compile = [];
    const active = () => frames.every((f) => f.parent && !f.taken && f.cond);
    for (const raw of macro.lines) {
      const directive = /^!(ifdef|ifndef|if|else|endif|error)\b\s*(.*)$/.exec(raw);
      if (directive) {
        applyDirective(compile, directive[1], expand(directive[2]), defines, name);
        continue;
      }
      if (!compile.every(Boolean)) continue;
      const logic = /^\$\{(If|ElseIf|Else|EndIf|AndIf|OrIf)\}\s*(.*)$/.exec(raw);
      if (logic) {
        applyLogic(frames, logic[1], expand(logic[2]), scenario, active());
        continue;
      }
      if (raw.startsWith("${")) throw new Error(`unsupported LogicLib word in ${name}: ${raw}`);
      if (!active()) continue;
      const line = expand(raw);
      const insert = /^!insertmacro\s+(\w+)\s*(.*)$/.exec(line);
      if (insert) {
        const [, callee, rest] = insert;
        const calleeArgs = tokens(rest);
        if (callee === RESOLVE_MACRO) {
          const [base, dir, leaf = ""] = calleeArgs;
          vars[PURGE_PATH_VAR] = [base, dir, leaf].filter(Boolean).join(SEPARATOR);
          actions.push({ kind: "resolve", base, dir, leaf });
        } else if (macros.has(callee) && !OPAQUE_MACROS.has(callee)) {
          run(callee, calleeArgs);
        } else {
          actions.push({ kind: "macro", name: callee });
        }
      } else if (/^RMDir\b/i.test(line)) {
        const rest = tokens(line).slice(1);
        const target = rest.at(-1);
        const recursive = rest[0]?.toLowerCase() === "/r";
        actions.push({ kind: "rmdir", recursive, raw: target, path: vars[target] ?? target });
      } else if (/^nsExec::/.test(line)) {
        actions.push({ kind: "exec", command: line });
      } else if (/^SetShellVarContext\b/.test(line)) {
        actions.push({ kind: "context", value: tokens(line)[1] });
      } else if (line.startsWith("!")) {
        throw new Error(`unsupported directive in simulated macro ${name}: ${line}`);
      }
    }
  };
  for (const entry of entries) run(entry, []);
  return actions;
}

/** 用仓库里的钩子跑一遍模拟。 */
export function simulateRepo(scenario, sources = loadSources()) {
  const macros = parseMacros(`${sources.nsh}\n${sources.hooks}`);
  const defines = { ...TEMPLATE_DEFINES, ...readDefines(sources.nsh) };
  return simulate(macros, HOOK_ENTRIES, scenario, defines);
}

/** 只留和清理相关的动作：删目录、清凭据与撤沙箱持久授权。 */
export function purgeActions(actions, defines) {
  const purgeArg = defines.STABLEDGE_PURGE_CREDENTIALS_ARG;
  const grantsArg = defines.STABLEDGE_CLEANUP_SANDBOX_GRANTS_ARG;
  return actions.flatMap((action) => {
    if (action.kind === "rmdir") {
      return [`${action.recursive ? "rmdir-r" : "rmdir"} ${action.path}`];
    }
    if (action.kind === "exec" && action.command.includes(purgeArg)) return ["purge-credentials"];
    if (action.kind === "exec" && action.command.includes(grantsArg)) {
      return ["cleanup-sandbox-grants"];
    }
    return [];
  });
}
