// 插件开发手册一致性检查的规则 R1–R7。每条规则只吃 `manual`（分册名 → 正文）和
// `sources`（`loadSources` 的结果），返回违规列表，便于测试注入假输入。
import { SOURCE_PATHS } from "./plugin-creator-docs-sources.mjs";
import {
  ERROR_CODE_EXEMPTIONS,
  NEGATION_CONTEXT,
  SDK_COUNTEREXAMPLES,
} from "./plugin-creator-docs-exemptions.mjs";
import {
  MANIFEST_FILE,
  MANUAL_DIR,
  NEGATION_LOOKBACK_LINES,
  NESTED_OBJECT_DEPTH,
  PERMISSION_SECTION_HEADING,
  PERMISSION_TABLE_HEADER,
  RULE,
  SDK_OVERVIEW_HEADING,
  SDK_REFERENCE_FILE,
  SKILL_FILE,
  SKILL_MAX_LINES,
  SKILL_MIN_LINES,
  WORKER_METHOD_FILES,
} from "./plugin-creator-docs-constants.mjs";

const MANUAL_ANY = "手册任一分册";
const word = (id) => new RegExp(`(?<![A-Za-z0-9_])${id.replace(/[.*]/g, "\\$&")}(?![A-Za-z0-9_])`);
const dotted = (id) =>
  new RegExp(`(?<![A-Za-z0-9_])${id.replace(/\./g, "\\.")}(?![A-Za-z0-9_]|\\.[A-Za-z0-9_])`);
const splitLines = (text) => text.split(/\r?\n/);

function hit(rule, id, where, expected) {
  return { rule, id, where, expected };
}

// ---------- R1 ----------

/** registry `worker_to_host` 方法与 SDK `WorkerHostMethod` 必须一致，且都写进 Worker 分册。 */
export function checkWorkerHostMethods(manual, sources) {
  const out = [];
  const registry = new Set(sources.workerToHost);
  const union = new Set(sources.workerHostUnion);
  const unionWhere = `${SOURCE_PATHS.workerSdk} WorkerHostMethod`;
  for (const name of registry) {
    if (!union.has(name)) {
      out.push(hit(RULE.WORKER_METHOD_SOURCES, name, SOURCE_PATHS.workerRegistry, unionWhere));
    }
  }
  for (const name of union) {
    if (!registry.has(name)) {
      out.push(hit(RULE.WORKER_METHOD_SOURCES, name, unionWhere, SOURCE_PATHS.workerRegistry));
    }
  }
  const text = WORKER_METHOD_FILES.map((file) => manual[file] ?? "").join("\n");
  for (const name of new Set([...registry, ...union])) {
    if (!dotted(name).test(text)) {
      const from = registry.has(name) ? SOURCE_PATHS.workerRegistry : SOURCE_PATHS.workerSdk;
      const expected = WORKER_METHOD_FILES.join(" 或 ");
      out.push(hit(RULE.WORKER_METHOD_MISSING, name, `来自 ${from}`, expected));
    }
  }
  return out;
}

// ---------- R2 / R3 ----------

/** 两个注册表的每个错误码都要在手册出现；豁免表里的码除外，且豁免必须仍然必要。 */
export function checkErrorCodesForward(manual, sources, exemptions = ERROR_CODE_EXEMPTIONS) {
  const out = [];
  const all = Object.values(manual).join("\n");
  const exempt = new Map(exemptions.map((entry) => [entry.code, entry]));
  const drop = "从 ERROR_CODE_EXEMPTIONS 删除";
  const expected = [
    ...sources.bridgeErrors.map((code) => [code, SOURCE_PATHS.bridgeRegistry]),
    ...sources.workerErrors.map((code) => [code, SOURCE_PATHS.workerRegistry]),
  ];
  const known = new Set(expected.map(([code]) => code));
  for (const [code, from] of expected) {
    const present = word(code).test(all);
    if (!present && !exempt.has(code)) {
      out.push(hit(RULE.ERROR_CODE_MISSING, code, `来自 ${from}`, MANUAL_ANY));
    } else if (present && exempt.has(code)) {
      out.push(hit(RULE.ERROR_EXEMPTION_STALE, code, "手册已写入", drop));
    }
  }
  for (const code of exempt.keys()) {
    if (!known.has(code)) out.push(hit(RULE.ERROR_EXEMPTION_STALE, code, "注册表已无此码", drop));
  }
  return out;
}

/**
 * 手册里每个 `PLUGIN_…` 必须在一级真源（注册表、登记册、Rust 常量文件）或宿主实现字面量里
 * 找到；`PLUGIN_X_*` 这种前缀写法要求至少匹配一个真码。返回 `{ violations, unregistered }`，
 * 后者是只在实现字面量里出现、未登记的码，作提示不判红。
 */
export function checkErrorCodesReverse(manual, sources) {
  const registered = new Set(sources.registeredCodes);
  const implementation = new Set(sources.implementationCodes);
  const known = [...registered, ...implementation];
  const violations = [];
  const unregistered = new Map();
  for (const [file, text] of Object.entries(manual)) {
    splitLines(text).forEach((line, index) => {
      for (const match of line.matchAll(/(?<![A-Za-z0-9_])PLUGIN_[A-Z0-9_]+/g)) {
        const code = match[0];
        const where = `${file}:${index + 1}`;
        if (code.endsWith("_")) {
          if (!known.some((candidate) => candidate.startsWith(code))) {
            violations.push(
              hit(RULE.ERROR_CODE_UNKNOWN, `${code}*`, where, "至少匹配一个真源错误码"),
            );
          }
        } else if (implementation.has(code) && !registered.has(code)) {
          if (!unregistered.has(code)) unregistered.set(code, where);
        } else if (!registered.has(code)) {
          const expected = "注册表 / docs/error-codes.md / Rust 错误码";
          violations.push(hit(RULE.ERROR_CODE_UNKNOWN, code, where, expected));
        }
      }
    });
  }
  return { violations, unregistered };
}

// ---------- R4 ----------

const PREFIXED = /stabledgePlugin((?:\??\.[A-Za-z_$][\w$]*)+)/g;
const INLINE_CODE = /`([^`\n]+)`/g;
const LEADING_CHAIN = /^([a-z][\w$]*)((?:\.[A-Za-z_$][\w$]*)+)(.*)$/;
const PARAGRAPH_START = /^\s*(?:[-*+]|\d+\.|#+)\s/;

/** 本行或同一段落往上至多 NEGATION_LOOKBACK_LINES 行有否定语；遇到空行或列表项开头即停。 */
export function negated(lines, index) {
  for (let i = index; i >= 0 && i >= index - NEGATION_LOOKBACK_LINES; i -= 1) {
    if (i < index && lines[i].trim() === "") return false;
    if (NEGATION_CONTEXT.test(lines[i])) return true;
    if (PARAGRAPH_START.test(lines[i])) return false;
  }
  return false;
}

function counterexample(id, lines, index, counterexamples) {
  return counterexamples.some((entry) => entry.path === id) && negated(lines, index);
}

/** 不属于界面 SDK、但同名前缀合法的标识符：协议方法/事件、权限、Worker SDK 上下文、浏览器全局。 */
function otherTruth(sources) {
  return new Set([
    ...sources.bridgeMethods,
    ...sources.bridgeEvents,
    ...sources.workerMethods,
    ...sources.permissions,
    ...sources.workerContextMembers.map((name) => `context.${name}`),
    ...sources.browserGlobalMembers.map((name) => `window.${name}`),
  ]);
}

function nestedObject(parent, sdk) {
  return parent.split(".").length >= NESTED_OBJECT_DEPTH && sdk.get(parent) === "object";
}

/**
 * (a) 任意位置的 `stabledgePlugin.<路径>` 必须是 SDK 成员；
 * (b) 行内代码里以 SDK 顶层命名空间开头、且带调用括号 / 含驼峰段 / 挂在 SDK 嵌套对象下的
 *     裸写路径，必须是 SDK 成员或上面的同名合法标识符。
 * 两者都允许 SDK_COUNTEREXAMPLES 中的反例，前提是同一段落里紧挨着写了否定语（见 `negated`）。
 */
export function checkSdkReverse(manual, sources, counterexamples = SDK_COUNTEREXAMPLES) {
  const out = [];
  const sdk = sources.sdk;
  const topLevel = new Set([...sdk.keys()].filter((key) => !key.includes(".")));
  const other = otherTruth(sources);
  for (const [file, text] of Object.entries(manual)) {
    const lines = splitLines(text);
    lines.forEach((line, index) => {
      const where = `${file}:${index + 1}`;
      const allowed = (id) => counterexample(id, lines, index, counterexamples);
      for (const match of line.matchAll(PREFIXED)) {
        const id = match[1].replace(/\?/g, "").slice(1);
        if (!sdk.has(id) && !allowed(id)) {
          const shown = `stabledgePlugin.${id}`;
          out.push(hit(RULE.SDK_PATH_UNKNOWN, shown, where, SOURCE_PATHS.workspaceSdk));
        }
      }
      for (const code of line.matchAll(INLINE_CODE)) {
        if (code[1].includes("stabledgePlugin")) continue;
        const chain = code[1].match(LEADING_CHAIN);
        if (!chain || !topLevel.has(chain[1])) continue;
        const id = chain[1] + chain[2];
        const parent = id.slice(0, id.lastIndexOf("."));
        const sdkLike =
          chain[3].startsWith("(") || /[A-Z]/.test(chain[2]) || nestedObject(parent, sdk);
        if (!sdkLike || sdk.has(id) || other.has(id) || allowed(id)) continue;
        out.push(hit(RULE.SDK_PATH_UNKNOWN, id, where, SOURCE_PATHS.workspaceSdk));
      }
    });
  }
  for (const entry of counterexamples) {
    if (sdk.has(entry.path)) {
      const drop = "从 SDK_COUNTEREXAMPLES 删除";
      out.push(hit(RULE.SDK_COUNTEREXAMPLE_STALE, entry.path, "SDK 已有此成员", drop));
    }
  }
  return out;
}

// ---------- R5 ----------

export function sectionLines(text, heading) {
  const lines = splitLines(text);
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) return [];
  const level = heading.match(/^#+/)[0].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#+\s/.test(line) && line.match(/^#+/)[0].length <= level);
  return end < 0 ? rest : rest.slice(0, end);
}

function overviewRowDocuments(rows, id) {
  const [top, ...rest] = id.split(".");
  const tail = rest.join(".");
  const row = rows.find((line) => new RegExp(`^\\|\\s*\`${top}\\??(\\(\\))?\``).test(line));
  if (!row) return false;
  if (!tail) return true;
  const tailPattern = new RegExp(`^${tail.replace(/\./g, "\\.")}(\\(|$)`);
  return [...row.matchAll(INLINE_CODE)].some((m) => tailPattern.test(m[1]));
}

/**
 * `StablEdgePluginApi` 逐层展开得到的每个方法都要在 sdk-reference.md 出现：要么写出完整点分
 * 路径（可带 `stabledgePlugin.` 前缀），要么在「API 总览」表该命名空间那一行用行内代码写出
 * 剩余路径（如 `i18n` 行的 `onChange`、`storage` 行的 `blob.put`）。
 */
export function checkSdkForward(manual, sources) {
  const text = manual[SDK_REFERENCE_FILE] ?? "";
  const rows = sectionLines(text, SDK_OVERVIEW_HEADING).filter((line) => line.startsWith("|"));
  const out = [];
  const from = `来自 ${SOURCE_PATHS.workspaceSdk}`;
  for (const [id, kind] of sources.sdk) {
    if (kind !== "method") continue;
    const full = id.includes(".") ? dotted(id).test(text) : new RegExp(`\\b${id}\\(`).test(text);
    if (!full && !overviewRowDocuments(rows, id)) {
      out.push(hit(RULE.SDK_METHOD_UNDOCUMENTED, id, from, `${MANUAL_DIR}/${SDK_REFERENCE_FILE}`));
    }
  }
  return out;
}

// ---------- R6 ----------

const PERMISSION_SHAPE = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+(?:\.\*|\*)?$/;
const PERMISSION_JSON = /"permission"\s*:\s*"([^"]+)"/g;

function permissionKnown(token, permissions) {
  if (!token.endsWith("*")) return permissions.includes(token);
  const prefix = token.replace(/\.?\*$/, "");
  return permissions.some((name) => name === prefix || name.startsWith(prefix));
}

function permissionTables(lines) {
  const rows = [];
  let inTable = false;
  lines.forEach((line, index) => {
    if (!line.startsWith("|")) inTable = false;
    else if (!inTable) inTable = line.split("|")[1]?.trim() === PERMISSION_TABLE_HEADER;
    else if (!/^\|\s*-/.test(line)) rows.push([index, line.split("|")[1] ?? ""]);
  });
  return rows;
}

function permissionSourceMismatch(sources) {
  const out = [];
  const { manifestSchema, permissionValidator } = SOURCE_PATHS;
  const rust = new Set(sources.rustPermissions);
  for (const name of sources.permissions) {
    if (!rust.has(name)) {
      out.push(hit(RULE.PERMISSION_SOURCES, name, manifestSchema, permissionValidator));
    }
  }
  for (const name of rust) {
    if (!sources.permissions.includes(name)) {
      out.push(hit(RULE.PERMISSION_SOURCES, name, permissionValidator, manifestSchema));
    }
  }
  return out;
}

/**
 * 权限语境（可操作判据）：(a) 任一分册 JSON 里的 `"permission": "<名>"`；(b) 表头第一格为
 * 「权限」的 Markdown 表，其第一列的行内代码；(c) manifest.md「requested_permissions」一节里
 * 形如权限名、且首段是真源权限命名空间的行内代码。三处的名字都必须在 manifest schema 枚举里。
 * 另校验 schema 枚举与 Rust 安装白名单一致。
 */
export function checkPermissions(manual, sources) {
  const out = permissionSourceMismatch(sources);
  const permissions = sources.permissions;
  const namespaces = new Set(permissions.map((name) => name.split(".")[0]));
  const report = (token, where) => {
    if (!permissionKnown(token, permissions)) {
      out.push(hit(RULE.PERMISSION_UNKNOWN, token, where, SOURCE_PATHS.manifestSchema));
    }
  };
  for (const [file, text] of Object.entries(manual)) {
    const lines = splitLines(text);
    lines.forEach((line, index) => {
      for (const m of line.matchAll(PERMISSION_JSON)) report(m[1], `${file}:${index + 1}`);
    });
    for (const [index, cell] of permissionTables(lines)) {
      for (const m of cell.matchAll(INLINE_CODE)) report(m[1], `${file}:${index + 1}`);
    }
  }
  const manifest = manual[MANIFEST_FILE] ?? "";
  const heading = PERMISSION_SECTION_HEADING;
  const start = splitLines(manifest).findIndex((line) => line.trim() === heading);
  sectionLines(manifest, PERMISSION_SECTION_HEADING).forEach((line, offset) => {
    for (const m of line.matchAll(INLINE_CODE)) {
      const token = m[1];
      if (PERMISSION_SHAPE.test(token) && namespaces.has(token.split(".")[0])) {
        report(token, `${MANIFEST_FILE}:${start + offset + 2}`);
      }
    }
  });
  return out;
}

// ---------- R7 ----------

/** 与 Python `str.splitlines()` 对齐：末尾换行不多算一行。 */
export function countLines(text) {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}

export function checkSkillLines(manual) {
  const count = countLines(manual[SKILL_FILE] ?? "");
  if (count >= SKILL_MIN_LINES && count <= SKILL_MAX_LINES) return [];
  const expected = `${SKILL_MIN_LINES}–${SKILL_MAX_LINES} 行`;
  return [hit(RULE.SKILL_LINES, `${count} 行`, `${MANUAL_DIR}/${SKILL_FILE}`, expected)];
}
