/**
 * Markdown 公式：把 `$…$`、`\(…\)`（行内）与 `$$…$$`、`\[…\]`（独立成行时为块级）
 * 交给 KaTeX 排版，作为 marked 扩展挂到 XMarkdown 的 `config` 上。
 *
 * 没用 `@ant-design/x-markdown/plugins/Latex`：它把行内公式也按 display 模式排版（行内公式
 * 被撑成大号居中），且单 `$` 规则会把「$5 和 $10」这类价格误认成公式。这里的单 `$` 规则沿用
 * Pandoc 的约定：开头 `$` 后不能是空白，结尾 `$` 前不能是空白、后面不能紧跟数字。
 */
import katex from "katex";
import "katex/dist/katex.min.css";
import type { XMarkdownProps } from "@ant-design/x-markdown";
import {
  KATEX_UNSUPPORTED_ENV_REPLACEMENTS,
  MATH_CLASS,
  MATH_RENDER_CACHE_MAX,
  MATH_SOURCE_MAX_CHARS,
  MATH_TOKEN,
} from "./constants";

type MarkedConfig = NonNullable<XMarkdownProps["config"]>;

interface MathToken {
  type: string;
  raw: string;
  text: string;
  displayMode: boolean;
}

const BLOCK_RULES: readonly RegExp[] = [
  /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/,
  /^ {0,3}\\\[([\s\S]+?)\\\][ \t]*(?:\n+|$)/,
];
const BLOCK_START = /(?:^|\n) {0,3}(?:\$\$|\\\[)/;

/**
 * 单 `$` 行内公式。结尾 `$` 前不能是空白：原写法是 `(?<!\s)\$`，但 macOS 12 自带 WebKit 15.x
 * （Safari < 16.4）不支持 lookbehind，且该常量在模块顶层，会让首屏 JS 直接抛 SyntaxError。
 * 改为要求公式体的最后一个单元（`\x` 转义对或单个普通字符）以非空白字符结尾；单元切分是确定的
 * （`\` 总与下一字符成对），懒匹配仍停在第一个可闭合的 `$`，匹配结果与原正则逐字相同
 * （等价性测试见 inlineDollarRule.test.ts）。
 */
export const INLINE_DOLLAR_RULE = /^\$(?![\s$])((?:\\[\s\S]|[^\\$\n])*?(?:\\\S|[^\\$\s]))\$(?!\d)/;

const INLINE_RULES: ReadonlyArray<{ rule: RegExp; displayMode: boolean }> = [
  { rule: /^\$\$((?:\\[\s\S]|[^\\$])+?)\$\$/, displayMode: true },
  { rule: /^\\\[([\s\S]+?)\\\]/, displayMode: true },
  { rule: /^\\\(([\s\S]+?)\\\)/, displayMode: false },
  { rule: INLINE_DOLLAR_RULE, displayMode: false },
];
const INLINE_START = /\$|\\\(|\\\[/;

const renderCache = new Map<string, string>();

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 公式源码 → KaTeX HTML；语法错误由 KaTeX 就地标红，其它异常退回源码文本。 */
export function renderMathHtml(source: string, displayMode: boolean): string {
  const key = `${displayMode ? "D" : "I"}:${source}`;
  const cached = renderCache.get(key);
  if (cached !== undefined) return cached;
  const tex = KATEX_UNSUPPORTED_ENV_REPLACEMENTS.reduce(
    (acc, [pattern, replacement]) => acc.replace(pattern, replacement),
    source,
  );
  let html: string;
  try {
    html = katex.renderToString(tex, { displayMode, throwOnError: false, output: "html" });
  } catch {
    html = escapeHtml(source);
  }
  if (renderCache.size >= MATH_RENDER_CACHE_MAX) renderCache.clear();
  renderCache.set(key, html);
  return html;
}

function toToken(type: string, raw: string, body: string, displayMode: boolean) {
  const text = body.trim();
  if (!text || text.length > MATH_SOURCE_MAX_CHARS) return undefined;
  return { type, raw, text, displayMode } satisfies MathToken;
}

function isMathToken(token: unknown): token is MathToken {
  if (typeof token !== "object" || token === null) return false;
  const candidate = token as Partial<MathToken>;
  return typeof candidate.text === "string" && typeof candidate.displayMode === "boolean";
}

function renderToken(token: unknown, className: string, tag: "div" | "span"): string {
  if (!isMathToken(token)) return "";
  const html = renderMathHtml(token.text, token.displayMode);
  const suffix = tag === "div" ? "\n" : "";
  return `<${tag} class="${className}">${html}</${tag}>${suffix}`;
}

function indexOrUndefined(src: string, rule: RegExp): number | undefined {
  const match = rule.exec(src);
  if (!match) return undefined;
  return match[0].startsWith("\n") ? match.index + 1 : match.index;
}

/** 供 XMarkdown `config` 使用；模块级常量，避免每次渲染重建 marked 实例。 */
export const markdownMathConfig: MarkedConfig = {
  extensions: [
    {
      name: MATH_TOKEN.BLOCK,
      level: "block",
      start: (src: string) => indexOrUndefined(src, BLOCK_START),
      tokenizer(src: string) {
        for (const rule of BLOCK_RULES) {
          const match = rule.exec(src);
          if (match) return toToken(MATH_TOKEN.BLOCK, match[0], match[1] ?? "", true);
        }
        return undefined;
      },
      renderer: (token) => renderToken(token, MATH_CLASS.BLOCK, "div"),
    },
    {
      name: MATH_TOKEN.INLINE,
      level: "inline",
      start: (src: string) => indexOrUndefined(src, INLINE_START),
      tokenizer(src: string) {
        for (const { rule, displayMode } of INLINE_RULES) {
          const match = rule.exec(src);
          if (match) return toToken(MATH_TOKEN.INLINE, match[0], match[1] ?? "", displayMode);
        }
        return undefined;
      },
      renderer: (token) => renderToken(token, MATH_CLASS.INLINE, "span"),
    },
  ],
};
