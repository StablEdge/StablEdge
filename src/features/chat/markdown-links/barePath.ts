/**
 * marked 行内扩展：正文里裸写的 Windows 盘符文件路径渲染成链接。
 *
 * 只生成带 {@link BARE_PATH_ATTR} 标记的 `<a>`，之后沿用现有链路：`ChatMarkdownLink` →
 * `parseHrefPathRef` → `MarkdownPathLink` 去 `fs_stat`，存在才变成可点链接，不存在退回纯文本。
 * 不认 UNC 的原因见 `windowsPath.ts`。
 */
import { BARE_PATH_ATTR, MARKDOWN_LINK_TOKEN, WINDOWS_DRIVE_START_RE } from "./constants";
import type { MarkedExtension, MarkedToken, MarkedTokenizerThis } from "./markedTypes";
import { BARE_DRIVE_PATH_RE } from "./windowsPath";

interface BarePathToken {
  type: string;
  raw: string;
  text: string;
  href: string;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

function isBarePathToken(token: unknown): token is BarePathToken {
  if (typeof token !== "object" || token === null) return false;
  const candidate = token as Partial<BarePathToken>;
  return typeof candidate.text === "string" && typeof candidate.href === "string";
}

function barePathTokenizer(this: MarkedTokenizerThis, src: string): MarkedToken | undefined {
  if (this.lexer.state.inLink) return undefined;
  const match = BARE_DRIVE_PATH_RE.exec(src);
  if (!match) return undefined;
  const text = match[0];
  // 行号后缀一并放进 href，由 `parseHrefPathRef` 拆出；marked 会把 `\` 编码成 `%5C`。
  return { type: MARKDOWN_LINK_TOKEN.BARE_PATH, raw: text, text, href: encodeURI(text) };
}

export const barePathExtension: MarkedExtension = {
  name: MARKDOWN_LINK_TOKEN.BARE_PATH,
  level: "inline",
  start(src: string) {
    const match = WINDOWS_DRIVE_START_RE.exec(src);
    return match ? match.index + match[1].length : undefined;
  },
  tokenizer: barePathTokenizer,
  renderer(token) {
    if (!isBarePathToken(token)) return false;
    return `<a href="${escapeHtml(token.href)}" ${BARE_PATH_ATTR}="">${escapeHtml(token.text)}</a>`;
  },
};
