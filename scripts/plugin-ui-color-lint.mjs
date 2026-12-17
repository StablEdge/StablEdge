/**
 * 插件 UI 裸颜色 lint：只告警，不阻断校验/打包。
 * 规则见 docs/plugin-developer/ui-theming.md：颜色只能用 `var(--se-*)`，品牌色仅允许在
 * `:root` 里写一行 `--se-accent` 覆盖。宿主 Rust 侧 plugin_pack 不做此检查。
 */

export const UI_COLOR_LINT_CODE = "PLUGIN_UI_BARE_COLOR";
export const UI_COLOR_LINT_DIR = "payload/ui/";
export const UI_COLOR_LINT_CSS_EXTENSION = ".css";
export const UI_COLOR_LINT_HTML_EXTENSIONS = [".html", ".htm"];
/** 唯一允许写裸颜色的变量覆盖（仅限 `:root` 规则块内）。 */
export const UI_COLOR_LINT_ALLOWED_OVERRIDE = "--se-accent";

/** 每条规则：id + 在 CSS 声明值里匹配的正则（必须带 g 标志）。 */
export const UI_COLOR_LINT_RULES = [
  { id: "hex", pattern: /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi },
  { id: "rgb", pattern: /(?<![\w-])rgba?\s*\(/gi },
  { id: "hsl", pattern: /(?<![\w-])hsla?\s*\(/gi },
  { id: "system-color", pattern: /(?<![\w-])(?:CanvasText|Canvas)(?![\w-])/gi },
];

const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;
const CSS_STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
const CSS_URL = /(?<![\w-])url\(([^)]*)\)/gi;
const ROOT_BLOCK = /(^|[\s;}])(:root(?:\[[^\]]*\])?)\s*\{([^{}]*)\}/g;
const OVERRIDE_DECLARATION = new RegExp(`${UI_COLOR_LINT_ALLOWED_OVERRIDE}\\s*:[^;}]*`, "g");
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const HTML_STYLE_BLOCK = /(<style\b[^>]*>)([\s\S]*?)<\/style>/gi;
const HTML_STYLE_ATTRIBUTE = /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;

/** 保留换行与长度地抹掉片段，保证后续偏移和行号不变。 */
const blank = (text) => text.replace(/[^\n]/g, " ");

function maskCss(css) {
  let masked = css.replace(CSS_COMMENT, blank).replace(CSS_STRING, blank);
  masked = masked.replace(CSS_URL, (whole, inner) => whole.replace(inner, blank(inner)));
  return masked.replace(
    ROOT_BLOCK,
    (whole, lead, selector, body) =>
      `${lead}${whole.slice(lead.length, whole.length - body.length - 1)}${body.replace(
        OVERRIDE_DECLARATION,
        blank,
      )}}`,
  );
}

/** 命中位置处于「属性: 值」的值部分（而不是选择器，如 `#add`）。 */
function inDeclarationValue(masked, index) {
  const start = Math.max(
    masked.lastIndexOf("{", index),
    masked.lastIndexOf("}", index),
    masked.lastIndexOf(";", index),
  );
  if (!masked.slice(start + 1, index).includes(":")) return false;
  const rest = masked.slice(index);
  const next = rest.search(/[{};]/);
  return next !== -1 && rest[next] !== "{";
}

function lineAndColumn(text, index) {
  const before = text.slice(0, index);
  const line = before.split("\n").length;
  return { line, column: index - before.lastIndexOf("\n") };
}

/** 扫描 CSS 文本；`offset` 为片段在原文件里的起点，用于换算行号。 */
function scanCss(css, source, offset, wrapAsDeclarations = false) {
  const wrapped = wrapAsDeclarations ? `{${css}}` : css;
  const shift = wrapAsDeclarations ? 1 : 0;
  const masked = maskCss(wrapped);
  const hits = [];
  for (const rule of UI_COLOR_LINT_RULES) {
    for (const match of masked.matchAll(rule.pattern)) {
      if (!inDeclarationValue(masked, match.index)) continue;
      hits.push({
        rule: rule.id,
        match: match[0].replace(/\s*\($/, "("),
        ...lineAndColumn(source, offset + match.index - shift),
      });
    }
  }
  return hits;
}

/** 返回 `{ rule, match, line, column }[]`，按行列排序。 */
export function findBareColors(text, kind) {
  const hits = [];
  if (kind === "css") {
    hits.push(...scanCss(text, text, 0));
  } else {
    const html = text.replace(HTML_COMMENT, blank);
    for (const match of html.matchAll(HTML_STYLE_BLOCK)) {
      hits.push(...scanCss(match[2], text, match.index + match[1].length));
    }
    for (const match of html.matchAll(HTML_STYLE_ATTRIBUTE)) {
      const value = match[2] ?? match[3];
      const valueOffset = match.index + match[1].length + 1;
      hits.push(...scanCss(value, text, valueOffset, true));
    }
  }
  return hits.sort((a, b) => a.line - b.line || a.column - b.column);
}

export function uiColorLintKind(path) {
  const normalized = String(path).replaceAll("\\", "/").toLowerCase();
  if (!normalized.startsWith(UI_COLOR_LINT_DIR)) return null;
  if (normalized.endsWith(UI_COLOR_LINT_CSS_EXTENSION)) return "css";
  return UI_COLOR_LINT_HTML_EXTENSIONS.some((ext) => normalized.endsWith(ext)) ? "html" : null;
}

/**
 * 扫描插件包内文件（`payload/...` 相对路径）。`readText(path)` 由调用方提供，读取失败的
 * 文件跳过（缺失文件由封闭文件集校验负责报错）。
 */
export async function lintPluginUiColors(files, readText) {
  const warnings = [];
  for (const path of [...files].sort()) {
    const kind = uiColorLintKind(path);
    if (!kind) continue;
    let text;
    try {
      text = await readText(path);
    } catch {
      continue;
    }
    for (const hit of findBareColors(text, kind)) {
      warnings.push({
        code: UI_COLOR_LINT_CODE,
        path,
        line: hit.line,
        column: hit.column,
        message: `${path}:${hit.line}:${hit.column} bare color "${hit.match}" (${hit.rule}); use var(--se-*) instead`,
      });
    }
  }
  return warnings;
}
