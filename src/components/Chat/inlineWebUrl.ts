/**
 * 行内代码里的网址：`` `http://127.0.0.1:8787/` `` 这类整段就是一个网址的行内代码渲染成网址链接。
 *
 * 与 `parseInlinePathRef` 分开：后者只认本机路径、明确拒绝带协议头的文本，这里不放宽它。
 */
import {
  BARE_WEB_URL_RE,
  WWW_DEFAULT_SCHEME,
  WWW_PREFIX,
} from "../../features/chat/markdown-links/constants";
import { trimUrlTail } from "../../features/chat/markdown-links/urlTail";
import { siteOrigin } from "./siteFavicon";

/** 整段是 http(s) / `www.` 网址时返回 href（末尾句读剔除，`www.` 补 `http://`），否则 null。 */
export function parseInlineWebUrl(raw: string): string | null {
  const text = raw.trim();
  if (!BARE_WEB_URL_RE.test(text)) return null;
  const trimmed = trimUrlTail(text);
  if (!trimmed) return null;
  const href = trimmed.toLowerCase().startsWith(WWW_PREFIX)
    ? `${WWW_DEFAULT_SCHEME}${trimmed}`
    : trimmed;
  return siteOrigin(href) ? href : null;
}
