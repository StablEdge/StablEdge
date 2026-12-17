#!/usr/bin/env node
/**
 * 用户主题白名单 codegen：protocol/theme/user-theme-tokens.json（唯一手写源头）→
 *   - src/generated/userThemeTokens.ts：前端校验与设置页用；
 *   - src-tauri/src/theme/generated_tokens.rs：宿主导入校验用（类型在同目录的 token_spec.rs）；
 *   - docs/主题包格式.md 里两个标记之间的字段表（标记外的正文是手写的）；
 *   - 内置 Skill theme-creator 的 references/tokens.md（user-theme-skill-doc.mjs）。
 *
 * 默认值不进 ts / rs / docs 产物：一律以 src/index.css 的 :root / .dark 为准，这里只校验每个名字在
 * index.css 里确有声明，防止白名单登记了一个界面根本不读的变量。只有 Skill 的 tokens.md 从 index.css
 * 原样抄出默认值给 Agent 参考。产物纳入 check:codegen:user-theme。
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { renderRustStrGroups } from "./user-theme-rust-layout.mjs";
import { renderSkillTokens } from "./user-theme-skill-doc.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_PATH = "protocol/theme/user-theme-tokens.json";
const HOST_CSS_PATH = "src/index.css";
export const USER_THEME_OUTPUT = {
  ts: "src/generated/userThemeTokens.ts",
  rust: "src-tauri/src/theme/generated_tokens.rs",
  doc: "docs/主题包格式.md",
  skill: "python/app/skills/builtin/theme-creator/references/tokens.md",
};
/** 与 scripts/loc-codegen-exclude.mjs 的 CODEGEN_HEADER_USER_THEME 逐字一致。 */
export const GENERATED_HEADER = "由 scripts/user-theme-codegen.mjs 生成，禁止手改";
const DOC_BEGIN = "<!-- user-theme-tokens:begin -->";
const DOC_END = "<!-- user-theme-tokens:end -->";
const DOC_FIELD_HEADER = "| 变量 | 分组 | 类型 | 范围 | 登录页 |";

const SUPPORTED_VERSION = 1;
const TOKEN_NAME = /^--[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KINDS = ["color", "length", "number", "percent", "shadow"];
const RANGED_KINDS = new Set(["length", "number", "percent"]);
/** 分组按出现顺序固定下来，文档表和 TS 联合类型都按这个顺序。 */
const GROUPS = [
  "text",
  "surface",
  "backdrop",
  "pane",
  "border",
  "brand",
  "status",
  "chat",
  "task",
  "flow",
  "other",
  "radius",
  "spacing",
  "shadow",
  "effect",
];
/**
 * 设备级登录页主题只能带这几组（方案 2.12 的 scope: "login"）。backdrop 组里只有 --login-backdrop
 * 标了 login（用户定：登录页用设备级主题），窗口背板各档仍只跟账号主题。
 */
const LOGIN_GROUPS = new Set(["text", "surface", "backdrop", "brand", "border", "radius"]);
const GROUP_LABEL = {
  text: "文字",
  surface: "表面",
  backdrop: "窗口与登录页背板",
  pane: "区块面板",
  border: "描边",
  brand: "品牌",
  status: "状态",
  chat: "对话",
  task: "任务",
  flow: "流程图",
  other: "其他",
  radius: "圆角",
  spacing: "间距与密度",
  shadow: "阴影",
  effect: "模糊与字距",
};
const KIND_LABEL = {
  color: "颜色",
  length: "长度（px）",
  number: "数值",
  percent: "百分比",
  shadow: "阴影",
};
const RUST_KIND = {
  color: "Color",
  length: "Length",
  number: "Number",
  percent: "Percent",
  shadow: "Shadow",
};

function fail(message) {
  throw new Error(`[user-theme-codegen] ${message}`);
}

/** index.css 里声明过的全部自定义属性名（不分选择器）。 */
function declaredProperties(css) {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return new Set([...body.matchAll(/(?:^|[\s;{])(--[A-Za-z0-9_-]+)\s*:/g)].map((m) => m[1]));
}

function validateRange(token) {
  const hasMin = token.min !== undefined;
  const hasMax = token.max !== undefined;
  if (!RANGED_KINDS.has(token.kind)) {
    if (hasMin || hasMax) fail(`${token.name}: ${token.kind} 类型不能写 min / max`);
    return;
  }
  if (!hasMin || !hasMax) fail(`${token.name}: ${token.kind} 类型必须同时写 min 和 max`);
  if (!Number.isFinite(token.min) || !Number.isFinite(token.max)) {
    fail(`${token.name}: min / max 必须是有限数字`);
  }
  if (token.min > token.max) fail(`${token.name}: min 大于 max`);
}

const ALLOWED_KEYS = new Set(["name", "group", "kind", "min", "max", "login"]);

function validateToken(token, declared, seen) {
  for (const key of Object.keys(token)) {
    if (!ALLOWED_KEYS.has(key)) fail(`${token.name ?? "?"}: 未知字段 ${key}`);
  }
  if (typeof token.name !== "string" || !TOKEN_NAME.test(token.name)) {
    fail(`变量名不合法：${JSON.stringify(token.name)}`);
  }
  if (seen.has(token.name)) fail(`${token.name} 重复登记`);
  seen.add(token.name);
  if (!GROUPS.includes(token.group)) fail(`${token.name}: 未知分组 ${token.group}`);
  if (!KINDS.includes(token.kind)) fail(`${token.name}: 未知类型 ${token.kind}`);
  validateRange(token);
  if (token.login !== undefined && typeof token.login !== "boolean") {
    fail(`${token.name}: login 只能是布尔值`);
  }
  if (token.login && !LOGIN_GROUPS.has(token.group)) {
    fail(`${token.name}: ${token.group} 组不能进登录页主题`);
  }
  if (!declared.has(token.name)) fail(`${token.name} 在 ${HOST_CSS_PATH} 里没有声明`);
}

function validateMonotonic(groups, byName) {
  if (!Array.isArray(groups)) fail("monotonicGroups 必须是数组");
  for (const group of groups) {
    if (!Array.isArray(group) || group.length < 2) fail("单调组至少要有两个变量");
    const kinds = new Set();
    for (const name of group) {
      const token = byName.get(name);
      if (!token) fail(`单调组里的 ${name} 不在白名单里`);
      kinds.add(token.kind);
    }
    if (kinds.size !== 1 || !RANGED_KINDS.has([...kinds][0])) {
      fail(`单调组 ${group.join(", ")} 必须是同一种可比大小的类型`);
    }
  }
}

export function loadSpec(sourceText, cssText) {
  const spec = JSON.parse(sourceText);
  if (spec.version !== SUPPORTED_VERSION) fail(`只支持 version ${SUPPORTED_VERSION}`);
  if (!Array.isArray(spec.tokens) || spec.tokens.length === 0) fail("tokens 不能为空");
  const declared = declaredProperties(cssText);
  const seen = new Set();
  for (const token of spec.tokens) validateToken(token, declared, seen);
  const tokens = spec.tokens.map((token) => ({
    name: token.name,
    group: token.group,
    kind: token.kind,
    min: token.min ?? null,
    max: token.max ?? null,
    login: token.login === true,
  }));
  const byName = new Map(tokens.map((token) => [token.name, token]));
  const monotonicGroups = spec.monotonicGroups ?? [];
  validateMonotonic(monotonicGroups, byName);
  return { version: spec.version, tokens, monotonicGroups };
}

const usedGroups = (tokens) => GROUPS.filter((group) => tokens.some((t) => t.group === group));
const tsNumber = (value) => (value === null ? "null" : String(value));
const rustNumber = (value) => {
  if (value === null) return "None";
  const text = String(value);
  return `Some(${text.includes(".") ? text : `${text}.0`})`;
};

export function renderTs({ version, tokens, monotonicGroups }) {
  const groups = usedGroups(tokens);
  const rows = tokens.map(
    (t) =>
      `  { name: "${t.name}", group: "${t.group}", kind: "${t.kind}", min: ${tsNumber(t.min)}, max: ${tsNumber(t.max)}, login: ${t.login} },`,
  );
  const mono = monotonicGroups.map((group) => `  [${group.map((n) => `"${n}"`).join(", ")}],`);
  return `// ${GENERATED_HEADER}
// 源头：${SOURCE_PATH}；改源头后运行 npm run codegen:user-theme。默认值以 ${HOST_CSS_PATH} 为准。

export const USER_THEME_TOKENS_VERSION = ${version} as const;

export type UserThemeTokenKind = ${KINDS.map((k) => `"${k}"`).join(" | ")};

export type UserThemeTokenGroup = ${groups.map((g) => `"${g}"`).join(" | ")};

export interface UserThemeTokenSpec {
  readonly name: string;
  readonly group: UserThemeTokenGroup;
  readonly kind: UserThemeTokenKind;
  /** length 按 px，percent 是百分数；color / shadow 没有范围。 */
  readonly min: number | null;
  readonly max: number | null;
  /** 设备级登录页主题能否带这一项。 */
  readonly login: boolean;
}

export const USER_THEME_TOKENS: readonly UserThemeTokenSpec[] = [
${rows.join("\n")}
];

/** 组内变量的取值必须单调不减（如圆角 xs ≤ sm ≤ … ≤ 3xl）。 */
export const USER_THEME_MONOTONIC_GROUPS: readonly (readonly string[])[] = [
${mono.join("\n")}
];
`;
}

export function renderRust({ version, tokens, monotonicGroups }) {
  const rows = tokens.map(
    (t) => `    UserThemeTokenSpec {
        name: "${t.name}",
        group: "${t.group}",
        kind: TokenKind::${RUST_KIND[t.kind]},
        min: ${rustNumber(t.min)},
        max: ${rustNumber(t.max)},
        login: ${t.login},
    },`,
  );
  const mono = renderRustStrGroups("USER_THEME_MONOTONIC_GROUPS", monotonicGroups);
  return `// ${GENERATED_HEADER}
use super::token_spec::{TokenKind, UserThemeTokenSpec};

pub const USER_THEME_TOKENS_VERSION: u32 = ${version};

pub static USER_THEME_TOKENS: &[UserThemeTokenSpec] = &[
${rows.join("\n")}
];

${mono}
`;
}

function rangeCell(token) {
  if (token.min === null) return "—";
  const unit = token.kind === "length" ? "px" : token.kind === "percent" ? "%" : "";
  return `${token.min}～${token.max}${unit}`;
}

export function renderDocTable({ version, tokens, monotonicGroups }) {
  const lines = [
    `<!-- ${GENERATED_HEADER}；源头 ${SOURCE_PATH}，白名单版本 ${version} -->`,
    "",
    `共 ${tokens.length} 个变量。`,
    "",
    "| 分组 | 数量 | 其中登录页可用 |",
    "| --- | --- | --- |",
  ];
  for (const group of usedGroups(tokens)) {
    const inGroup = tokens.filter((t) => t.group === group);
    const login = inGroup.filter((t) => t.login).length;
    lines.push(`| ${GROUP_LABEL[group]}（\`${group}\`） | ${inGroup.length} | ${login} |`);
  }
  lines.push("", DOC_FIELD_HEADER, "| --- | --- | --- | --- | --- |");
  for (const t of tokens) {
    const login = t.login ? "可用" : "—";
    lines.push(
      `| \`${t.name}\` | ${GROUP_LABEL[t.group]} | ${KIND_LABEL[t.kind]} | ${rangeCell(t)} | ${login} |`,
    );
  }
  if (monotonicGroups.length > 0) {
    lines.push("", "取值必须单调不减的组：", "");
    for (const group of monotonicGroups) {
      lines.push(`- ${group.map((n) => `\`${n}\``).join(" ≤ ")}`);
    }
  }
  return lines.join("\n");
}

export function renderSkillDoc(spec, cssText) {
  const meta = {
    header: GENERATED_HEADER,
    source: SOURCE_PATH,
    groups: GROUPS,
    groupLabel: GROUP_LABEL,
  };
  return renderSkillTokens(spec, cssText, meta);
}

export function spliceDoc(docText, table) {
  const begin = docText.indexOf(DOC_BEGIN);
  const end = docText.indexOf(DOC_END);
  if (begin < 0 || end < 0 || end < begin) {
    fail(`${USER_THEME_OUTPUT.doc} 缺少 ${DOC_BEGIN} / ${DOC_END} 标记`);
  }
  const head = docText.slice(0, begin + DOC_BEGIN.length);
  return `${head}\n${table}\n${docText.slice(end)}`;
}

async function writeOutput(relative, content) {
  const absolute = resolve(ROOT, relative);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, content, "utf8");
}

async function main() {
  const inputs = [SOURCE_PATH, HOST_CSS_PATH, USER_THEME_OUTPUT.doc];
  const [sourceText, cssText, docText] = await Promise.all(
    inputs.map((path) => readFile(resolve(ROOT, path), "utf8")),
  );
  const spec = loadSpec(sourceText, cssText);
  await writeOutput(USER_THEME_OUTPUT.ts, renderTs(spec));
  await writeOutput(USER_THEME_OUTPUT.rust, renderRust(spec));
  await writeOutput(USER_THEME_OUTPUT.doc, spliceDoc(docText, renderDocTable(spec)));
  await writeOutput(USER_THEME_OUTPUT.skill, renderSkillDoc(spec, cssText));
  const outputs = Object.values(USER_THEME_OUTPUT).join(", ");
  console.log(`[user-theme-codegen] ${spec.tokens.length} tokens → ${outputs}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
