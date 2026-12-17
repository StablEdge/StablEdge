/**
 * marked 行内扩展：正文裸网址遇到中文、全角标点即结束。
 *
 * marked 15 的 GFM url 规则 `[^\s<]*` 一直吞到空白，回退规则只认 ASCII 标点，于是
 * 「（http://x.com/a）」「http://x.com/a。后文」「http://x.com/a获取详情」的 href 都会带上后面的字。
 * 这里在 CJK 字符处截断，再按 marked 原有的 ASCII 回退规则修剪末尾，其余行为与内置规则一致：
 * 链接文字里（`[…](…)`、`<a>…</a>`）不重复识别。
 */
import {
  CJK_SAFE_URL_RE,
  MARKDOWN_LINK_TOKEN,
  URL_START_RE,
  WWW_DEFAULT_SCHEME,
  WWW_PREFIX,
} from "./constants";
import type { MarkedExtension, MarkedToken, MarkedTokenizerThis } from "./markedTypes";
import { backpedalUrl } from "./urlTail";

function cjkUrlTokenizer(this: MarkedTokenizerThis, src: string): MarkedToken | undefined {
  if (this.lexer.state.inLink) return undefined;
  const match = CJK_SAFE_URL_RE.exec(src);
  if (!match) return undefined;
  const text = backpedalUrl(match[0]);
  if (!text) return undefined;
  const href = text.toLowerCase().startsWith(WWW_PREFIX) ? `${WWW_DEFAULT_SCHEME}${text}` : text;
  // 类型直接用 `link`：交给 marked 默认的链接渲染，与内置 url 规则产出的 token 完全同形。
  return { type: "link", raw: text, href, text, tokens: [{ type: "text", raw: text, text }] };
}

export const cjkUrlExtension: MarkedExtension = {
  name: MARKDOWN_LINK_TOKEN.CJK_URL,
  level: "inline",
  start(src: string) {
    const index = src.search(URL_START_RE);
    return index < 0 ? undefined : index;
  },
  tokenizer: cjkUrlTokenizer,
};
