/**
 * 粘贴链接落成网页引用 chip，以及 Ctrl+Shift+V「粘贴为纯文本」的逃生口。
 *
 * 只有整段粘贴内容恰好是一条 http(s) 链接时才转换：夹在句子里的链接按原样粘贴，
 * 不改写用户的文字。chip 与从工作区拖网页进来的引用同一种（`<page:[标题, URL]>`）。
 */
import type { ContextReference } from "../../../entities/chat";
import { buildContextReference } from "../../../components/Chat/chatInput/contextReference";
import { LINK_CHIP_PROTOCOLS, LINK_TITLE_WWW_PREFIX, PLAIN_PASTE_WINDOW_MS } from "./constants";

const WHITESPACE = /\s/;
const TRAILING_SLASH = /\/$/;

function safeDecode(text: string): string {
  try {
    return decodeURI(text);
  } catch {
    return text;
  }
}

/** 展示名：域名（去 www.）+ 路径，不含查询串；只有域名时就是域名。 */
export function linkTitle(url: URL): string {
  const host = url.hostname.startsWith(LINK_TITLE_WWW_PREFIX)
    ? url.hostname.slice(LINK_TITLE_WWW_PREFIX.length)
    : url.hostname;
  return `${host}${safeDecode(url.pathname).replace(TRAILING_SLASH, "")}`;
}

/** 文本整体是一条 http(s) 链接时返回网页引用，否则 null。 */
export function linkReferenceFromText(text: string | null | undefined): ContextReference | null {
  const trimmed = text?.trim() ?? "";
  if (!trimmed || WHITESPACE.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (!LINK_CHIP_PROTOCOLS.includes(url.protocol) || !url.hostname) return null;
  return buildContextReference({ kind: "web_page", title: linkTitle(url), target: trimmed });
}

let plainPasteAt = 0;

/** 在输入框里按下 Ctrl/⌘+Shift+V：接下来的那次粘贴按纯文本处理。 */
export function markPlainPaste(now = Date.now()): void {
  plainPasteAt = now;
}

/** 本次粘贴是否为「粘贴为纯文本」；读一次即复位。 */
export function consumePlainPaste(now = Date.now()): boolean {
  const plain = plainPasteAt > 0 && now - plainPasteAt <= PLAIN_PASTE_WINDOW_MS;
  plainPasteAt = 0;
  return plain;
}
